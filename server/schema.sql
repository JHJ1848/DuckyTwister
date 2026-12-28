PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 3000;
PRAGMA secure_delete = FAST;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  avatar INTEGER NOT NULL CHECK (avatar BETWEEN 0 AND 11),
  salt BLOB NOT NULL,
  password_hash BLOB NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  cover INTEGER NOT NULL CHECK (cover BETWEEN 0 AND 9),
  owner_id INTEGER NOT NULL REFERENCES users(id),
  code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS members (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, user_id)
) STRICT;
CREATE INDEX IF NOT EXISTS user_rooms ON members(user_id, room_id);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  client_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reply_to INTEGER REFERENCES messages(id),
  width INTEGER,
  height INTEGER,
  bytes INTEGER,
  UNIQUE (room_id, user_id, client_id)
) STRICT;
CREATE INDEX IF NOT EXISTS room_history ON messages(room_id, id);
CREATE INDEX IF NOT EXISTS room_images ON messages(room_id, id) WHERE bytes IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_replies ON messages(reply_to);

-- Keep large values out of text queries and commit both sizes with the message.
CREATE TABLE IF NOT EXISTS images (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  thumb BLOB NOT NULL,
  full BLOB NOT NULL
) STRICT;
