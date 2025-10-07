const express = require('express');
const { auth } = require('express-openid-connect');
const { exec } = require('child_process');
const { Pool } = require('pg');
const bcrypt = require('bcrypt');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const archiver = require('archiver');
const { create } = require('xmlbuilder2');
require('dotenv').config();

const app = express();

// PostgreSQL connection pool for TAK user management
const pgPool = new Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'tak_users', // Separate DB for user management
  user: process.env.DB_USER || 'martiuser',
  password: process.env.DB_PASSWORD || 't2BMSshGwULJzbWJ',
  max: 20,
  idleTimeoutMillis: 30000,
});

// Middleware
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static('public'));
app.set('trust proxy', true);

// === Password pattern used in UI and server-side validation ===
const PASSWORD_PATTERN = String.raw`^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[-_!@#$%^&*(){}$begin:math:display$$end:math:display$+=~|":;<>,./\\?]).{15,}$`;

// === Require Auth0-verified email before creating a TAK account ===
const requiresVerifiedEmail = (req, res, next) => {
  if (!req?.oidc?.user?.email_verified) {
    return res.redirect('/protected?error=' + encodeURIComponent('Please verify your email first.'));
  }
  next();
};

// === Reload TAK after XML changes (uses systemd; fall back to restart) ===
function reloadTakServer() {
  exec('sudo systemctl reload takserver || sudo systemctl restart takserver', (error, stdout, stderr) => {
    if (error) console.error('TAK reload error:', error, stderr);
    else console.log('✓ TAK server reloaded');
  });
}

// Auth0 configuration
const config = {
  authRequired: false,
  auth0Logout: true,
  secret: process.env.SECRET || 'a-long-randomly-generated-string-stored-in-env',
  baseURL: process.env.BASE_URL || 'http://localhost:3000',
  clientID: process.env.CLIENT_ID,
  issuerBaseURL: process.env.ISSUER_BASE_URL,
  clientSecret: process.env.CLIENT_SECRET,
  clientAuthMethod: 'client_secret_post',
  authorizationParams: {
    response_type: 'code',
    scope: 'openid profile email'
  }
};

console.log('Auth0 Config Check:');
console.log('- CLIENT_ID:', config.clientID ? 'Set ✓' : 'MISSING ✗');
console.log('- ISSUER_BASE_URL:', config.issuerBaseURL ? 'Set ✓' : 'MISSING ✗');
console.log('- CLIENT_SECRET:', config.clientSecret ? 'Set ✓' : 'MISSING ✗');
console.log('- BASE_URL:', config.baseURL);

app.use(auth(config));

// Initialize database schema
async function initializeDatabase() {
  const client = await pgPool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS tak_users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) UNIQUE NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        auth0_user_id VARCHAR(255),
        groups TEXT[] DEFAULT ARRAY['__ANON__'],
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        last_login TIMESTAMP,
        enabled BOOLEAN DEFAULT TRUE
      );
      
      CREATE INDEX IF NOT EXISTS idx_tak_users_username ON tak_users(username);
      CREATE INDEX IF NOT EXISTS idx_tak_users_email ON tak_users(email);
      CREATE INDEX IF NOT EXISTS idx_tak_users_auth0_id ON tak_users(auth0_user_id);
      
      CREATE TABLE IF NOT EXISTS tak_user_audit (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255),
        action VARCHAR(50),
        details TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    console.log('✓ Database schema initialized');
  } catch (error) {
    console.error('Database initialization error:', error);
  } finally {
    client.release();
  }
}

// Generate UserAuthenticationFile.xml from database
async function regenerateUserAuthXML() {
  try {
    const result = await pgPool.query(`
      SELECT username, password_hash, groups 
      FROM tak_users 
      WHERE enabled = TRUE
      ORDER BY username
    `);
    
    // Build XML structure
    const root = create({ version: '1.0', encoding: 'UTF-8' })
      .ele('UserAuthenticationFile');
    
    for (const user of result.rows) {
      const userEle = root.ele('User', {
        identifier: user.username,
        password: user.password_hash
      });
      
      const groupList = userEle.ele('groupList');
      for (const group of user.groups) {
        groupList.ele('group', { name: group });
      }
    }
    
    const xml = root.end({ prettyPrint: true });
    
    // Write to TAK Server location
    const xmlPath = '/opt/tak/UserAuthenticationFile.xml';
    await fs.writeFile(xmlPath, xml);
    
    console.log(`✓ UserAuthenticationFile.xml regenerated with ${result.rows.length} users`);
    
    // Audit log
    await pgPool.query(`
      INSERT INTO tak_user_audit (username, action, details)
      VALUES ('SYSTEM', 'XML_REGENERATED', $1)
    `, [`Generated XML with ${result.rows.length} users`]);
    
    return true;
  } catch (error) {
    console.error('Error regenerating UserAuthenticationFile.xml:', error);
    return false;
  }
}

// Provision TAK user in our DB, regenerate XML, reload TAK
async function provisionTAKUser(auth0User, takPassword, takUsername) {
  const username = takUsername.trim().toLowerCase(); // normalize
  const email = auth0User.email;
  const auth0UserId = auth0User.sub;

  const passwordHash = await bcrypt.hash(takPassword, 10); // bcrypt cost 10

  try {
    // Hard insert to avoid silently overwriting another user's password
    await pgPool.query(`
      INSERT INTO tak_users (username, email, password_hash, auth0_user_id, groups)
      VALUES ($1, $2, $3, $4, $5)
    `, [username, email, passwordHash, auth0UserId, ['__ANON__']]);

    // Regenerate XML and reload TAK so change is live immediately
    const ok = await regenerateUserAuthXML();
    if (!ok) throw new Error('Failed to regenerate UserAuthenticationFile.xml');
    reloadTakServer();

    // Audit
    await pgPool.query(`
      INSERT INTO tak_user_audit (username, action, details)
      VALUES ($1, 'USER_PROVISIONED', $2)
    `, [username, `Email: ${email}, Auth0: ${auth0UserId}`]);

    return { success: true, username, email };
  } catch (error) {
    // Unique violation (username already taken)
    if (error && error.code === '23505') {
      throw new Error('That username is already in use. Please choose another.');
    }
    console.error('Error provisioning TAK user:', error);
    throw error;
  }
}

// Check if user already has TAK account
async function getTAKUser(email) {
  try {
    const result = await pgPool.query(`
      SELECT username, email, created_at, enabled
      FROM tak_users
      WHERE email = $1
    `, [email]);
    
    return result.rows.length > 0 ? result.rows[0] : null;
  } catch (error) {
    console.error('Error fetching TAK user:', error);
    return null;
  }
}

const requiresAuth = (req, res, next) => {
  if (!req.oidc.isAuthenticated()) {
    return res.redirect('/login');
  }
  next();
};

app.get('/', (req, res) => {
  if (req.oidc.isAuthenticated()) {
    return res.redirect('/protected');
  }
  
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>TAK Certificate Portal</title>
      <link rel="icon" type="image/png" href="/logo.png">
      <style>
        body { font-family: Arial, sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; background: #1a1a1a; color: #d4d4d4; }
        .logo { text-align: center; margin-bottom: 30px; }
        .logo img { max-width: 200px; height: auto; }
        .btn { display: inline-block; padding: 10px 20px; margin: 10px 5px; text-decoration: none;
               background: #333; color: #d4d4d4; border-radius: 5px; border: none; cursor: pointer; }
        .btn:hover { background: #555; }
        h1 { color: #e0e0e0; }
      </style>
    </head>
    <body>
      <div class="logo">
        <img src="/logo.png" alt="TAK Logo">
      </div>
      <h1>Welcome to TAK Certificate Portal</h1>
      <p>This portal allows you to create TAK users and enroll for automatic certificate generation.</p>
      <p>Please log in to access protected content.</p>
      <a href="/login" class="btn">Login</a>
    </body>
    </html>
  `);
});

app.get('/protected', requiresAuth, async (req, res) => {
  const user = req.oidc.user;

  // Check if user already has TAK account
  const existingTAKUser = await getTAKUser(user.email);
  console.log('RENDER /protected -> user=%s  existingTAKUser=%s  cwd=%s  file=%s  pid=%s',
    req.oidc?.user?.email,
    !!existingTAKUser,
    process.cwd(),
    __filename,
    process.pid
  );
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>TAK Certificate Portal</title>
      <link rel="icon" type="image/png" href="/logo.png">
      <style>
        body { font-family: Arial, sans-serif; max-width: 700px; margin: 50px auto; padding: 20px; background: #1a1a1a; color: #d4d4d4; }
        .logo { text-align: center; margin-bottom: 20px; }
        .logo img { max-width: 150px; height: auto; }
        .btn { display: inline-block; padding: 10px 20px; margin: 10px 5px; text-decoration: none; background: #333; color: #d4d4d4; border-radius: 5px; border: none; cursor: pointer; }
        .btn:hover { background: #555; }
        .btn-primary { background: #0066cc; }
        .btn-primary:hover { background: #0052a3; }
        .protected { background: #2a2a2a; padding: 20px; border-radius: 5px; margin: 20px 0; color: #d4d4d4; }
        .user-details { background: #2a2a2a; padding: 15px; border-radius: 5px; margin: 20px 0; color: #d4d4d4; }
        pre { background: #0f0f0f; padding: 10px; border-radius: 5px; overflow-x: auto; color: #b0b0b0; }
        form { background: #2a2a2a; padding: 20px; border-radius: 5px; margin: 20px 0; }
        input[type="text"], input[type="password"] { padding: 8px; margin: 5px; background: #333; color: #d4d4d4; border: 1px solid #555; border-radius: 3px; width: 90%; }
        .success { background: #1a4d1a; color: #90ee90; padding: 15px; border-radius: 5px; margin: 10px 0; }
        .error { background: #4d1a1a; color: #ff6b6b; padding: 15px; border-radius: 5px; margin: 10px 0; }
        .info { background: #1a3a4d; color: #6bb6ff; padding: 15px; border-radius: 5px; margin: 10px 0; }
        .warning { background: #4d3a1a; color: #ffb66b; padding: 15px; border-radius: 5px; margin: 10px 0; }
        label { display: block; margin-top: 10px; color: #d4d4d4; }
        h1, h2, h3 { color: #e0e0e0; }
        .instructions { background: #2a2a2a; padding: 15px; border-radius: 5px; margin: 20px 0; font-size: 14px; }
        .instructions ol { margin-left: 20px; }
        .instructions li { margin: 8px 0; }
      </style>
    </head>
    <body>
      <div class="logo">
        <img src="/logo.png" alt="TAK Logo">
      </div>
      <h1>TAK Certificate Portal</h1>
      <div class="user-details">
        <h2>User Information</h2>
        <p><strong>Name:</strong> ${user.name || 'N/A'}</p>
        <p><strong>Email:</strong> ${user.email || 'N/A'}</p>
        ${existingTAKUser ? `
          <div class="info">
            <strong>✓ TAK Account Active</strong><br>
            Username: <code>${existingTAKUser.username}</code><br>
            Created: ${new Date(existingTAKUser.created_at).toLocaleString()}
          </div>
        ` : ''}
      </div>
      ${!existingTAKUser ? `
        <div class="warning">
          <strong>⚠ No TAK Account</strong><br>
          Choose a username and password to create your TAK account.
        </div>
        <h3>Create TAK Account</h3>
        <form action="/create-tak-account" method="POST">
          <label for="tak_username">TAK Username:</label>
          <input type="text" id="tak_username" name="tak_username" required minlength="3" maxlength="32"
                 pattern="^[a-zA-Z0-9._-]+$"
                 placeholder="e.g. skylar_tak_user">
          <small style="color: #999;">Letters, numbers, dashes, underscores, and dots only</small>

          <label for="tak_password">TAK Password:</label>
          <input type="password" id="tak_password" name="tak_password" required minlength="15"
                 pattern='${PASSWORD_PATTERN}'
                 title="Min 15 chars: uppercase, lowercase, number, special char"
                 placeholder="MySecure123!Pass">

          <label for="tak_password_confirm">Confirm Password:</label>
          <input type="password" id="tak_password_confirm" name="tak_password_confirm" required minlength="15">

          <br><br>
          <button type="submit" class="btn btn-primary">Create TAK Account</button>
        </form>
      ` : `
        <div class="instructions">
          <h3>📱 Connect Your TAK Client</h3>
          <p><strong>Server:</strong> ${process.env.TAK_SERVER_ADDRESS || 'your-tak-server.com'}:8446</p>
          <p><strong>Username:</strong> <code>${existingTAKUser.username}</code></p>
          <p><strong>Password:</strong> [Your TAK password]</p>
          <h4>Automatic Certificate Enrollment (Recommended)</h4>
          <ol>
            <li>Open ATAK/iTAK on your device</li>
            <li>Go to Settings → Network Preferences → TAK Servers</li>
            <li>Add new server connection:
              <ul>
                <li>Address: <code>${process.env.TAK_SERVER_ADDRESS || 'your-tak-server.com'}:8446</code></li>
                <li>☑ Check "Use Authentication"</li>
                <li>☑ Check "Enroll for Client Certificate"</li>
                <li>Username: <code>${existingTAKUser.username}</code></li>
                <li>Password: [Your TAK password]</li>
              </ul>
            </li>
            <li>Tap Save — the server will generate and deliver your certificate automatically.</li>
          </ol>
        </div>
      `}
      ${req.query.success ? `<div class="success">${decodeURIComponent(req.query.success)}</div>` : ''}
      ${req.query.error ? `<div class="error">Error: ${decodeURIComponent(req.query.error)}</div>` : ''}
      <br><br>
      <a href="/logout" class="btn">Logout</a>
    </body>
    </html>
  `);
});

// Create TAK account (writes to database + regenerates XML + reloads TAK)
app.post('/create-tak-account', requiresAuth, requiresVerifiedEmail, async (req, res) => {
  const { tak_username, tak_password, tak_password_confirm } = req.body;
  const auth0User = req.oidc.user;

  // Username validation first
  const usernameRegex = /^[a-zA-Z0-9._-]{3,32}$/;
  if (!usernameRegex.test(tak_username)) {
    return res.redirect(`/protected?error=${encodeURIComponent('Username must be 3–32 characters (letters, numbers, . _ - only)')}`);
  }

  // Password checks
  if (tak_password !== tak_password_confirm) {
    return res.redirect(`/protected?error=${encodeURIComponent('Passwords do not match')}`);
  }
  const passwordRegex = new RegExp(PASSWORD_PATTERN);
  if (!passwordRegex.test(tak_password)) {
    return res.redirect(`/protected?error=${encodeURIComponent('Password must be at least 15 characters with uppercase, lowercase, number, and special character')}`);
  }

  try {
    await provisionTAKUser(auth0User, tak_password, tak_username);
    return res.redirect(`/protected?success=${encodeURIComponent('TAK account created! You can now enroll your client for automatic certificate generation.')}`);
  } catch (error) {
    console.error('TAK account creation error:', error);
    return res.redirect(`/protected?error=${encodeURIComponent(error.message || 'Failed to create TAK account')}`);
  }
});

// Admin endpoint to view all TAK users (optional - add proper auth!)
app.get('/admin/users', requiresAuth, async (req, res) => {
  try {
    const result = await pgPool.query(`
      SELECT username, email, groups, created_at, last_login, enabled
      FROM tak_users
      ORDER BY created_at DESC
    `);
    
    res.json({
      success: true,
      users: result.rows,
      count: result.rows.length
    });
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// Admin endpoint to manually regenerate XML
app.post('/admin/regenerate-xml', requiresAuth, async (req, res) => {
  try {
    const success = await regenerateUserAuthXML();
    if (success) {
      res.json({ success: true, message: 'UserAuthenticationFile.xml regenerated' });
    } else {
      res.status(500).json({ error: 'Failed to regenerate XML' });
    }
  } catch (error) {
    console.error('Error regenerating XML:', error);
    res.status(500).json({ error: error.message });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(err.status || 500).send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Error</title>
      <link rel="icon" type="image/png" href="/logo.png">
      <style>
        body { font-family: Arial, sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; background: #1a1a1a; color: #d4d4d4; }
        .btn { display: inline-block; padding: 10px 20px; margin: 10px; text-decoration: none;
               background: #333; color: #d4d4d4; border-radius: 5px; }
      </style>
    </head>
    <body>
      <h1>Error</h1>
      <p>${err.message}</p>
      <p><a href="/" class="btn">Back to Home</a></p>
    </body>
    </html>
  `);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, closing database pool...');
  await pgPool.end();
  process.exit(0);
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Auth0 configured: ${config.issuerBaseURL ? 'Yes ✓' : 'No ✗'}`);
  
  // Initialize database on startup
  await initializeDatabase();
  
  // Generate initial XML if database has users
  const result = await pgPool.query('SELECT COUNT(*) FROM tak_users WHERE enabled = TRUE');
  if (result.rows[0].count > 0) {
    console.log(`Found ${result.rows[0].count} existing TAK users, regenerating XML...`);
    await regenerateUserAuthXML();
  }
});