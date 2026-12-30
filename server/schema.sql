PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 3000;
PRAGMA secure_delete = FAST;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  avatar INTEGER NOT NULL CHECK (avatar BETWEEN 0 AND 35),
  avatar_version TEXT,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  gender TEXT CHECK (gender IN ('male', 'female', 'private')),
  salt BLOB NOT NULL,
  password_hash BLOB NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS avatars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS verified_emails (
  email_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS session_devices (
  session_digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
  public_id TEXT NOT NULL UNIQUE,
  device TEXT NOT NULL,
  created_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS user_sessions ON sessions(user_id, expires_at);
CREATE TABLE IF NOT EXISTS user_blocks (
  user_id INTEGER NOT NULL REFERENCES users(id),
  blocked_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY(user_id, blocked_id),
  CHECK (user_id <> blocked_id)
) STRICT;
CREATE INDEX IF NOT EXISTS blocked_users ON user_blocks(blocked_id, user_id);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
-- ID 0 satisfies the legacy rooms.owner_id foreign key but has no login.
CREATE TRIGGER IF NOT EXISTS reject_system_session BEFORE INSERT ON sessions
WHEN NEW.user_id = 0 BEGIN
  SELECT RAISE(ABORT, 'System identity cannot sign in');
END;

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  cover INTEGER NOT NULL CHECK (cover BETWEEN 0 AND 9),
  owner_id INTEGER NOT NULL REFERENCES users(id),
  code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS single_plaza ON rooms(owner_id) WHERE owner_id = 0;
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
  recalled INTEGER NOT NULL DEFAULT 0 CHECK (recalled IN (0, 1)),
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
-- No row means legacy media. A NULL payload deliberately reuses a tiny static thumb.
-- Keep the preview in its own b-tree so a grid never materializes a full image.
CREATE TABLE IF NOT EXISTS image_micro (
  message_id INTEGER PRIMARY KEY REFERENCES images(message_id) ON DELETE CASCADE,
  data BLOB
) STRICT;

-- Voice recordings and mention positions share the message transaction and backup.
CREATE TABLE IF NOT EXISTS voices (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  duration REAL NOT NULL CHECK (duration > 0 AND duration <= 60.25),
  data BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS mentions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  start INTEGER NOT NULL CHECK (start >= 0),
  end INTEGER NOT NULL CHECK (end > start),
  unread INTEGER NOT NULL CHECK (unread IN (0, 1)),
  PRIMARY KEY (message_id, start)
) STRICT;
CREATE INDEX IF NOT EXISTS mention_inbox ON mentions(user_id, unread, message_id);

CREATE TABLE IF NOT EXISTS presence_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('online','busy','away','invisible')),
  dnd INTEGER NOT NULL CHECK (dnd IN (0,1))
) STRICT;

-- A private library entry and a sent message grant separate access to an asset.
CREATE TABLE IF NOT EXISTS sticker_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  digest BLOB NOT NULL UNIQUE,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  animated INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  thumb BLOB NOT NULL,
  full BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sticker_micro (
  asset_id INTEGER PRIMARY KEY REFERENCES sticker_assets(id) ON DELETE CASCADE,
  data BLOB
) STRICT;
CREATE TABLE IF NOT EXISTS user_stickers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asset_id INTEGER NOT NULL REFERENCES sticker_assets(id),
  name TEXT NOT NULL,
  keywords TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  PRIMARY KEY (user_id, asset_id)
) STRICT;
CREATE INDEX IF NOT EXISTS library_asset ON user_stickers(asset_id);
CREATE TABLE IF NOT EXISTS message_stickers (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  asset_id INTEGER REFERENCES sticker_assets(id),
  official TEXT,
  CHECK ((asset_id IS NULL) <> (official IS NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS sent_asset ON message_stickers(asset_id);
CREATE TRIGGER IF NOT EXISTS collect_removed_sticker AFTER DELETE ON user_stickers BEGIN
  DELETE FROM sticker_assets WHERE id = OLD.asset_id
    AND NOT EXISTS (SELECT 1 FROM user_stickers WHERE asset_id = OLD.asset_id)
    AND NOT EXISTS (SELECT 1 FROM message_stickers WHERE asset_id = OLD.asset_id);
END;
CREATE TRIGGER IF NOT EXISTS collect_recalled_sticker AFTER DELETE ON message_stickers
WHEN OLD.asset_id IS NOT NULL BEGIN
  DELETE FROM sticker_assets WHERE id = OLD.asset_id
    AND NOT EXISTS (SELECT 1 FROM user_stickers WHERE asset_id = OLD.asset_id)
    AND NOT EXISTS (SELECT 1 FROM message_stickers WHERE asset_id = OLD.asset_id);
END;

-- Keep binary payloads out of the timeline query. Each attachment shares the
-- lifetime and permissions of its message. Downloads are always explicit.
CREATE TABLE IF NOT EXISTS attachments (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('file','original')),
  name TEXT NOT NULL,
  extension TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 16777216),
  data BLOB NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS attachment_type ON attachments(kind, extension, message_id);

CREATE TABLE IF NOT EXISTS bot_identity (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  handle TEXT NOT NULL UNIQUE CHECK (handle = 'tibo')
) STRICT;
CREATE TRIGGER IF NOT EXISTS reject_bot_session BEFORE INSERT ON sessions
WHEN EXISTS (SELECT 1 FROM bot_identity WHERE user_id = NEW.user_id) BEGIN
  SELECT RAISE(ABORT, 'Bot cannot sign in');
END;
CREATE TABLE IF NOT EXISTS feedback_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  message_id INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  context TEXT,
  created_at INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  reply TEXT,
  screenshot BLOB
) STRICT;
CREATE INDEX IF NOT EXISTS feedback_queue ON feedback_events(done,id);
CREATE INDEX IF NOT EXISTS feedback_owner ON feedback_events(user_id,id);
CREATE INDEX IF NOT EXISTS feedback_expiry ON feedback_events(created_at);
CREATE TABLE IF NOT EXISTS feedback_updates (
  event_id INTEGER NOT NULL REFERENCES feedback_events(id) ON DELETE CASCADE,
  update_id TEXT NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (event_id,update_id)
) STRICT;
CREATE TABLE IF NOT EXISTS x_relay_posts (
  post_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  message_id INTEGER NOT NULL REFERENCES messages(id)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS x_relay_message ON x_relay_posts(message_id);
