-- Profile: contact details, job info and regional preferences of a user, plus the avatar file record.
-- first_name/last_name are the editable parts of users.name (name stays the display name every other service reads).
-- timezone / language / date_format are NULL until the user picks one: the app then follows the browser.

ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS department VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS language VARCHAR(10);
ALTER TABLE users ADD COLUMN IF NOT EXISTS date_format VARCHAR(10);

-- One avatar per user, stored by the files-service (the bytes live in the configured storage provider).
CREATE TABLE IF NOT EXISTS user_avatars (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    file_id UUID NOT NULL,
    file_name TEXT NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    file_size INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- "Active sessions" lists the live refresh-token families of one user.
CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_user_family ON auth_refresh_tokens(user_id, family_id);
