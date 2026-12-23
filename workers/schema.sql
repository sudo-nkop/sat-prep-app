-- Daybreak D1 schema. The first five tables match SCHEMA in server/app.py column for column,
-- so the same rows (and the same password hashes) work on both backends.
-- Apply with:  npx wrangler d1 execute daybreak --remote --file schema.sql
-- Safe to re-run: every statement is IF NOT EXISTS. Keep semicolons out of comments
-- (test/setup.js splits this file on them).

-- AUTOINCREMENT: a deleted account's id is never given to another one.
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL,              -- seconds since epoch
  last_login_at INTEGER,
  entitlements  TEXT NOT NULL DEFAULT '{}'     -- JSON
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,               -- sha256 hex of the bearer token
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,                 -- sha256 hex of the token in the emailed link
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS progress (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,                 -- ms since epoch
  size       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY,
  client_id   TEXT UNIQUE,                     -- lets offline clients retry without duplicates
  created_at  INTEGER NOT NULL,
  question_id TEXT,
  skill       TEXT,
  section     TEXT,
  reason      TEXT NOT NULL,
  message     TEXT NOT NULL DEFAULT '',
  email       TEXT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  app_version TEXT,
  user_agent  TEXT,
  status      TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX IF NOT EXISTS reports_status ON reports(status, created_at);

-- Workers-only: the Python server keeps rate-limit counters in memory, but a Worker has
-- no memory that lasts between requests, so the counters live here (fixed windows).
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,               -- bucket:subject:window-start
  count        INTEGER NOT NULL,
  window_end   INTEGER NOT NULL                -- when the row stops counting, seconds since epoch
);
CREATE INDEX IF NOT EXISTS rate_limits_end ON rate_limits(window_end);
