-- FORUGH STORE: Supabase identity mapping
-- Safe additive migration; existing users remain unchanged.
ALTER TABLE users ADD COLUMN auth_provider TEXT;
ALTER TABLE users ADD COLUMN auth_subject TEXT;

-- SQLite permits multiple NULL values in a normal unique index.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_auth_identity
ON users(auth_provider, auth_subject);
