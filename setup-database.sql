-- Create database
CREATE DATABASE tak_users;

-- Connect to database
\c tak_users

-- Create tables
CREATE TABLE tak_users (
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

CREATE TABLE tak_user_audit (
    id SERIAL PRIMARY KEY,
    username VARCHAR(255),
    action VARCHAR(50),
    details TEXT,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_tak_users_username ON tak_users(username);
CREATE INDEX idx_tak_users_email ON tak_users(email);
CREATE INDEX idx_tak_users_auth0_id ON tak_users(auth0_user_id);
CREATE INDEX idx_tak_user_audit_username ON tak_user_audit(username);
CREATE INDEX idx_tak_user_audit_created ON tak_user_audit(created_at);

GRANT ALL PRIVILEGES ON DATABASE tak_users TO martiuser;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO martiuser;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO martiuser;
