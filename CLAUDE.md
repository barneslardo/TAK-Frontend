# CLAUDE.md - TAK Certificate Portal

## Project Overview

**TAK Certificate Portal** is a Node.js/Express web application that bridges Auth0 authentication with TAK (Team Awareness Kit) server user management. It provides a self-service portal for users to create TAK accounts and enroll for automatic certificate generation.

### Key Features
- Auth0 OpenID Connect authentication with email verification
- PostgreSQL-backed user management
- Automatic TAK user provisioning with password hashing (bcrypt)
- Dynamic XML generation for TAK server authentication
- Automatic TAK server reload after user changes
- Audit logging for all user operations
- Dark-themed responsive UI

### Technology Stack
- **Runtime**: Node.js
- **Web Framework**: Express v5.1.0
- **Authentication**: express-openid-connect v2.19.2 (Auth0)
- **Database**: PostgreSQL via pg v8.16.3
- **Password Hashing**: bcrypt v5.1.1 (cost factor: 10)
- **XML Generation**: xmlbuilder2 v3.1.1
- **Process Management**: PM2 (production), nodemon (development)
- **File Handling**: archiver v7.0.1

---

## Codebase Structure

```
TAK-Frontend/
├── index.js                    # Main application (480 lines) - ALL routes, logic, and HTML
├── package.json                # Dependencies and npm scripts
├── setup-database.sql          # PostgreSQL schema initialization
├── .gitignore                  # Git ignore rules (.env, package-lock.json)
├── public/
│   └── logo.png               # TAK logo (1024x1024 PNG)
└── .env                        # Environment variables (NOT in repo)
```

### Architecture Pattern
This is a **monolithic single-file application** with:
- Backend routes and business logic in `index.js`
- HTML/CSS embedded as template literals (server-side rendering)
- No separate frontend framework (vanilla JavaScript for client-side validation)
- Direct PostgreSQL queries (no ORM)

---

## Database Schema

### Table: `tak_users`
Primary user account storage.

| Column | Type | Constraints | Purpose |
|--------|------|-------------|---------|
| `id` | SERIAL | PRIMARY KEY | Auto-incrementing user ID |
| `username` | VARCHAR(255) | UNIQUE, NOT NULL | TAK username (normalized lowercase) |
| `email` | VARCHAR(255) | UNIQUE, NOT NULL | User email from Auth0 |
| `password_hash` | VARCHAR(255) | NOT NULL | bcrypt hash (cost 10) |
| `auth0_user_id` | VARCHAR(255) | - | Auth0 subject identifier |
| `groups` | TEXT[] | DEFAULT ['__ANON__'] | TAK group memberships |
| `created_at` | TIMESTAMP | DEFAULT NOW() | Account creation time |
| `updated_at` | TIMESTAMP | DEFAULT NOW() | Last update time |
| `last_login` | TIMESTAMP | - | Last login timestamp (unused currently) |
| `enabled` | BOOLEAN | DEFAULT TRUE | Account active status |

**Indexes:**
- `idx_tak_users_username` on `username`
- `idx_tak_users_email` on `email`
- `idx_tak_users_auth0_id` on `auth0_user_id`

### Table: `tak_user_audit`
Audit trail for user operations.

| Column | Type | Purpose |
|--------|------|---------|
| `id` | SERIAL | Primary key |
| `username` | VARCHAR(255) | User or 'SYSTEM' |
| `action` | VARCHAR(50) | Action type (USER_PROVISIONED, XML_REGENERATED) |
| `details` | TEXT | Action details |
| `created_at` | TIMESTAMP | Event timestamp |

**Indexes:**
- `idx_tak_user_audit_username` on `username`
- `idx_tak_user_audit_created` on `created_at`

---

## Environment Variables

Create a `.env` file in the project root:

```env
# PostgreSQL Database
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=tak_users
DB_USER=martiuser
DB_PASSWORD=t2BMSshGwULJzbWJ

# Auth0 Configuration
CLIENT_ID=your-auth0-client-id
ISSUER_BASE_URL=https://your-tenant.auth0.com
CLIENT_SECRET=your-auth0-client-secret
SECRET=a-long-randomly-generated-session-secret

# Application Settings
BASE_URL=http://localhost:3000
PORT=3000
TAK_SERVER_ADDRESS=your-tak-server.com
```

**Required Variables:**
- `CLIENT_ID`, `ISSUER_BASE_URL`, `CLIENT_SECRET` - Auth0 credentials
- Database credentials - PostgreSQL connection

**Optional Variables:**
- `PORT` - Server port (default: 3000)
- `BASE_URL` - Application URL (default: http://localhost:3000)
- `TAK_SERVER_ADDRESS` - Shown in UI connection instructions

---

## Development Workflow

### Initial Setup

1. **Install PostgreSQL** and create database:
```bash
psql -U postgres -f setup-database.sql
```

2. **Install dependencies**:
```bash
npm install
```

3. **Configure environment variables**:
```bash
cp .env.example .env  # Create .env and fill in values
```

4. **Start development server**:
```bash
npm run dev  # Uses nodemon for auto-reload
```

5. **Start production server**:
```bash
npm start  # Uses PM2
```

### Database Initialization
The application automatically creates tables on startup if they don't exist (lines 76-111 in `index.js`). You can also run `setup-database.sql` manually.

---

## Key Routes & Endpoints

### Public Routes
| Route | Method | Purpose | Auth |
|-------|--------|---------|------|
| `/` | GET | Landing page | None |
| `/login` | GET | Auth0 login (auto-configured) | None |
| `/logout` | GET | Auth0 logout (auto-configured) | None |

### Protected Routes
| Route | Method | Purpose | Auth Required |
|-------|--------|---------|---------------|
| `/protected` | GET | User dashboard | Auth0 |
| `/create-tak-account` | POST | Create TAK user | Auth0 + Verified Email |
| `/admin/users` | GET | List all users (JSON) | Auth0 |
| `/admin/regenerate-xml` | POST | Regenerate XML manually | Auth0 |

### Middleware Stack
1. `express.json()` - Parse JSON bodies
2. `express.urlencoded()` - Parse form data
3. `express.static('public')` - Serve static files
4. `auth()` - Auth0 OIDC middleware
5. Custom `requiresAuth()` - Check authentication (index.js:213-218)
6. Custom `requiresVerifiedEmail()` - Check email verification (index.js:36-41)

---

## Key Conventions & Patterns

### Code Style
- **No external frontend framework** - HTML is embedded in template literals
- **Inline CSS** - All styles in `<style>` tags within HTML responses
- **Dark theme** - Background `#1a1a1a`, text `#d4d4d4`
- **Direct SQL queries** - No ORM, using parameterized queries with `$1, $2` placeholders
- **Async/await** - All database operations use async/await pattern
- **Error handling** - Try-catch blocks with specific error messages

### Security Patterns

#### 1. Password Validation
```javascript
// Pattern used in both client and server validation (index.js:33)
const PASSWORD_PATTERN = String.raw`^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[-_!@#$%^&*(){}$$$+~=|":;<>,./\\?]).{15,}$`;
```
**Requirements:**
- Minimum 15 characters
- At least one uppercase letter
- At least one lowercase letter
- At least one digit
- At least one special character

#### 2. Username Validation
```javascript
// Pattern (index.js:376)
const usernameRegex = /^[a-zA-Z0-9._-]{3,32}$/;
```
**Requirements:**
- 3-32 characters
- Alphanumeric plus `.`, `-`, `_` only
- Normalized to lowercase on creation (index.js:162)

#### 3. SQL Injection Prevention
Always use parameterized queries:
```javascript
// GOOD - Parameterized query
await pgPool.query('SELECT * FROM tak_users WHERE email = $1', [email]);

// BAD - String concatenation (NEVER DO THIS)
await pgPool.query(`SELECT * FROM tak_users WHERE email = '${email}'`);
```

#### 4. Email Verification Requirement
The `requiresVerifiedEmail` middleware (index.js:36-41) ensures users verify their Auth0 email before creating TAK accounts.

#### 5. Password Hashing
```javascript
// Always use bcrypt with cost factor 10 (index.js:166)
const passwordHash = await bcrypt.hash(takPassword, 10);
```

#### 6. Unique Constraint Handling
```javascript
// Handle PostgreSQL unique violation (error code 23505)
if (error && error.code === '23505') {
  throw new Error('That username is already in use. Please choose another.');
}
```

---

## Application Workflow

### User Account Creation Flow
```
1. User visits / → Redirected to /login if not authenticated
2. User authenticates with Auth0 (OpenID Connect)
3. Auth0 redirects back to /protected
4. App queries PostgreSQL for existing TAK account by email
5. If no TAK account exists → Display creation form
6. User submits username + password
7. Server validates:
   - Email is verified (middleware)
   - Username format (3-32 chars, alphanumeric + . - _)
   - Password complexity (15+ chars, mixed case, digit, special)
   - Passwords match
8. Hash password with bcrypt (cost 10)
9. Insert into tak_users table
10. Regenerate UserAuthenticationFile.xml from all enabled users
11. Write XML to /opt/tak/UserAuthenticationFile.xml
12. Reload TAK server via systemctl
13. Log to tak_user_audit table
14. Redirect to /protected with success message
```

### XML Generation (index.js:114-158)
The `regenerateUserAuthXML()` function:
1. Queries all enabled users from `tak_users`
2. Builds XML structure using xmlbuilder2:
```xml
<?xml version="1.0" encoding="UTF-8"?>
<UserAuthenticationFile>
  <User identifier="username" password="bcrypt_hash">
    <groupList>
      <group name="__ANON__"/>
    </groupList>
  </User>
  <!-- More users... -->
</UserAuthenticationFile>
```
3. Writes to `/opt/tak/UserAuthenticationFile.xml`
4. Logs to audit table

### TAK Server Reload (index.js:44-49)
```javascript
// Attempts reload first, falls back to restart
exec('sudo systemctl reload takserver || sudo systemctl restart takserver', ...)
```
**Note:** Requires sudo permissions for the Node.js process user.

---

## Testing & Validation

### Manual Testing Checklist
- [ ] Landing page renders with logo
- [ ] Login redirects to Auth0
- [ ] Auth0 callback returns to /protected
- [ ] Unverified email shows error message
- [ ] TAK account creation form validates:
  - [ ] Username length (3-32 chars)
  - [ ] Username characters (alphanumeric + . - _)
  - [ ] Password length (15+ chars)
  - [ ] Password complexity (upper, lower, digit, special)
  - [ ] Passwords match
- [ ] Duplicate username shows error
- [ ] Successful creation shows success message
- [ ] XML file generated at `/opt/tak/UserAuthenticationFile.xml`
- [ ] TAK server reloads
- [ ] Audit log entries created
- [ ] Admin endpoints return JSON

### Database Validation
```sql
-- Check user count
SELECT COUNT(*) FROM tak_users;

-- Check audit log
SELECT * FROM tak_user_audit ORDER BY created_at DESC LIMIT 10;

-- Verify user groups
SELECT username, groups FROM tak_users;

-- Check enabled status
SELECT username, enabled FROM tak_users WHERE enabled = FALSE;
```

---

## Common Development Tasks

### Adding a New Route
```javascript
// Add after existing routes in index.js
app.get('/new-route', requiresAuth, async (req, res) => {
  const user = req.oidc.user;
  // Your logic here
  res.send(/* HTML template */);
});
```

### Modifying User Groups
```javascript
// Update user groups in provisionTAKUser() function (index.js:173)
await pgPool.query(`
  INSERT INTO tak_users (username, email, password_hash, auth0_user_id, groups)
  VALUES ($1, $2, $3, $4, $5)
`, [username, email, passwordHash, auth0UserId, ['__ANON__', 'NEW_GROUP']]);
```

### Adding Database Columns
1. Update `initializeDatabase()` function in index.js
2. Update `setup-database.sql`
3. Modify relevant queries to include new column
4. Test with fresh database

### Changing Password Requirements
1. Update `PASSWORD_PATTERN` constant (index.js:33)
2. Update form input pattern attribute (index.js:328)
3. Update validation error message (index.js:387)
4. Update form title attribute (index.js:329)

### Adding New Audit Events
```javascript
// In relevant function
await pgPool.query(`
  INSERT INTO tak_user_audit (username, action, details)
  VALUES ($1, $2, $3)
`, [username, 'NEW_ACTION', 'Description of action']);
```

---

## AI Assistant Guidelines

### When Making Changes

1. **Always read files before editing** - Use the Read tool before Edit/Write
2. **Preserve existing patterns** - Match coding style, indentation, and conventions
3. **Use parameterized queries** - Never use string concatenation for SQL
4. **Test security changes** - Be extra careful with authentication and validation
5. **Update related code** - If changing validation, update both client and server
6. **Maintain audit trail** - Add audit log entries for new user-facing actions
7. **Consider XML regeneration** - If changing user data, ensure XML regenerates
8. **Check middleware order** - Auth middleware must run before protected routes

### Code Patterns to Follow

#### HTML Template Literals
```javascript
res.send(`
  <!DOCTYPE html>
  <html>
  <head>
    <title>Page Title</title>
    <link rel="icon" type="image/png" href="/logo.png">
    <style>
      body { background: #1a1a1a; color: #d4d4d4; /* Dark theme */ }
    </style>
  </head>
  <body>
    ${req.query.error ? `<div class="error">${decodeURIComponent(req.query.error)}</div>` : ''}
  </body>
  </html>
`);
```

#### Database Query Pattern
```javascript
async function queryDatabase() {
  try {
    const result = await pgPool.query(`
      SELECT column1, column2
      FROM table_name
      WHERE condition = $1
    `, [value]);
    return result.rows;
  } catch (error) {
    console.error('Error description:', error);
    throw error; // or return null, depending on context
  }
}
```

#### Route Handler Pattern
```javascript
app.post('/endpoint', requiresAuth, async (req, res) => {
  const { field1, field2 } = req.body;
  const user = req.oidc.user;

  // Validation
  if (!field1 || field1.length < 3) {
    return res.redirect(`/protected?error=${encodeURIComponent('Validation message')}`);
  }

  try {
    // Business logic
    await someOperation();
    return res.redirect(`/protected?success=${encodeURIComponent('Success message')}`);
  } catch (error) {
    console.error('Operation error:', error);
    return res.redirect(`/protected?error=${encodeURIComponent(error.message)}`);
  }
});
```

### Don't Break These

1. **Auth0 Configuration** (lines 52-73) - Critical for authentication
2. **Database Connection Pool** (lines 16-24) - Shared across all queries
3. **Password Pattern** (line 33) - Used in both client and server validation
4. **XML Generation Logic** (lines 114-158) - TAK server depends on this format
5. **Bcrypt Cost Factor** (line 166) - Changing affects all future passwords
6. **Middleware Order** (lines 27-30, 73) - Auth must run before protected routes
7. **Graceful Shutdown** (lines 459-463) - Prevents connection leaks

### Adding Features - Best Practices

#### For New User-Facing Features
1. Add route handler
2. Add HTML template with dark theme styling
3. Add validation (client and server)
4. Add audit logging
5. Add error handling with user-friendly messages
6. Test with both success and failure cases

#### For New Database Operations
1. Add query function with try-catch
2. Use parameterized queries ($1, $2, ...)
3. Handle unique constraint violations (error.code === '23505')
4. Add audit log entry if modifying user data
5. Release client connections if using manual client.connect()

#### For Security-Sensitive Changes
1. Review OWASP Top 10 vulnerabilities
2. Add input validation (whitelist approach)
3. Use bcrypt for any password storage
4. Require email verification for privileged operations
5. Add rate limiting if exposing new endpoints
6. Log security-relevant events to audit table

### Debugging Tips

#### Check Auth0 Configuration
```javascript
// Startup logs show Auth0 config status (lines 67-71)
console.log('Auth0 Config Check:');
console.log('- CLIENT_ID:', config.clientID ? 'Set ✓' : 'MISSING ✗');
```

#### Check Database Connection
```bash
# Test PostgreSQL connection
psql -h 127.0.0.1 -U martiuser -d tak_users

# Check if tables exist
\dt

# View recent audit logs
SELECT * FROM tak_user_audit ORDER BY created_at DESC LIMIT 10;
```

#### Check XML Generation
```bash
# View generated XML
cat /opt/tak/UserAuthenticationFile.xml

# Check TAK server status
sudo systemctl status takserver
```

#### Check Application Logs
```bash
# Development (nodemon)
npm run dev

# Production (PM2)
pm2 logs

# Check for errors
grep -i error /path/to/log/file
```

---

## Deployment Checklist

### Pre-Deployment
- [ ] Set all environment variables in `.env`
- [ ] Run `setup-database.sql` on PostgreSQL server
- [ ] Grant sudo permissions for `systemctl reload takserver`
- [ ] Ensure `/opt/tak/UserAuthenticationFile.xml` is writable
- [ ] Configure Auth0 application with correct callback URLs
- [ ] Set production `BASE_URL` in environment
- [ ] Install PM2 globally: `npm install -g pm2`

### Production Configuration
- [ ] Use HTTPS (configure reverse proxy)
- [ ] Set `NODE_ENV=production`
- [ ] Use strong `SECRET` for session encryption
- [ ] Configure PostgreSQL connection pooling (already set to max: 20)
- [ ] Enable PostgreSQL SSL if remote database
- [ ] Set up log rotation for PM2
- [ ] Configure firewall rules (allow port 3000 or reverse proxy port)

### Post-Deployment
- [ ] Test Auth0 login flow
- [ ] Create test TAK account
- [ ] Verify XML generation
- [ ] Check TAK server reloads successfully
- [ ] Monitor application logs for errors
- [ ] Test admin endpoints
- [ ] Verify audit logging

---

## File Locations & Permissions

| File/Directory | Location | Permissions | Purpose |
|----------------|----------|-------------|---------|
| Application | `/home/user/TAK-Frontend/` | 755 | Application root |
| Main script | `index.js` | 644 | Main application file |
| Static assets | `public/` | 755 (dir), 644 (files) | Logo and static files |
| TAK XML | `/opt/tak/UserAuthenticationFile.xml` | 644 (writable by app user) | TAK authentication file |
| Environment | `.env` | 600 (owner read/write only) | Secrets and config |

### Required Permissions
- Node.js process user must have:
  - Write access to `/opt/tak/UserAuthenticationFile.xml`
  - Sudo permission for `systemctl reload takserver` and `systemctl restart takserver`

Example sudoers configuration:
```
# /etc/sudoers.d/takserver-reload
nodeuser ALL=(ALL) NOPASSWD: /bin/systemctl reload takserver
nodeuser ALL=(ALL) NOPASSWD: /bin/systemctl restart takserver
```

---

## Known Limitations & Future Enhancements

### Current Limitations
1. **No rate limiting** - Consider adding express-rate-limit
2. **No CSRF protection** - Forms should use CSRF tokens
3. **Admin endpoints not protected** - Add role-based access control
4. **No user password reset** - Relies on Auth0 for account management
5. **No group management UI** - Groups hardcoded to `['__ANON__']`
6. **No certificate download** - Users must enroll via TAK client
7. **Single file architecture** - Consider splitting routes/models as codebase grows

### Potential Enhancements
- [ ] Add user profile editing
- [ ] Implement group assignment UI
- [ ] Add certificate generation and download
- [ ] Add user deletion/disabling
- [ ] Add role-based admin panel
- [ ] Add rate limiting and CSRF protection
- [ ] Add unit and integration tests
- [ ] Split into modular structure (routes, models, middleware)
- [ ] Add API documentation (OpenAPI/Swagger)
- [ ] Add health check endpoint
- [ ] Add metrics and monitoring (Prometheus)

---

## Support & Resources

### TAK Server Documentation
- TAK Server: https://tak.gov/
- ATAK/iTAK Client Apps: Available on app stores

### Dependencies Documentation
- Express: https://expressjs.com/
- express-openid-connect: https://github.com/auth0/express-openid-connect
- bcrypt: https://github.com/kelektiv/node.bcrypt.js
- pg (node-postgres): https://node-postgres.com/
- xmlbuilder2: https://oozcitak.github.io/xmlbuilder2/

### Database
- PostgreSQL Docs: https://www.postgresql.org/docs/

### Auth0
- Auth0 Dashboard: https://manage.auth0.com/
- Auth0 Docs: https://auth0.com/docs

---

## Version History

- **v2.0.0** (Current) - Auth0 + PostgreSQL integration, automatic XML generation
- **v1.x** - Legacy version (if applicable)

---

## License & Contact

**License:** Not specified in codebase
**Maintainer:** Contact repository owner for support

---

*Last Updated: 2025-11-16*
*Document Version: 1.0*
