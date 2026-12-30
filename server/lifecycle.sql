CREATE TABLE IF NOT EXISTS privacy_records(
 id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),kind TEXT NOT NULL,version TEXT NOT NULL,
 digest TEXT NOT NULL,accepted_at INTEGER NOT NULL,source TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS privacy_by_user ON privacy_records(user_id,kind,id DESC);
CREATE TABLE IF NOT EXISTS privacy_documents(digest TEXT PRIMARY KEY,kind TEXT NOT NULL,version TEXT NOT NULL,body TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS storage_daily(day INTEGER NOT NULL,user_id INTEGER NOT NULL,bytes INTEGER NOT NULL, PRIMARY KEY(day,user_id)) STRICT;
CREATE INDEX IF NOT EXISTS storage_by_user ON storage_daily(user_id,day);
CREATE TABLE IF NOT EXISTS storage_audit(id INTEGER PRIMARY KEY,actor INTEGER NOT NULL,action TEXT NOT NULL,created_at INTEGER NOT NULL,count INTEGER NOT NULL,bytes INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS storage_expiry ON messages(created_at,id) WHERE recalled=0;
CREATE INDEX IF NOT EXISTS storage_owner ON messages(user_id,created_at,id) WHERE recalled=0;
CREATE TRIGGER IF NOT EXISTS storage_images AFTER INSERT ON images BEGIN
 INSERT INTO storage_daily SELECT unixepoch()/86400,user_id,length(new.full)+length(new.thumb) FROM messages WHERE id=new.message_id
 ON CONFLICT(day,user_id) DO UPDATE SET bytes=bytes+excluded.bytes; END;
CREATE TRIGGER IF NOT EXISTS storage_voice AFTER INSERT ON voices BEGIN
 INSERT INTO storage_daily SELECT unixepoch()/86400,user_id,length(new.data) FROM messages WHERE id=new.message_id
 ON CONFLICT(day,user_id) DO UPDATE SET bytes=bytes+excluded.bytes; END;
CREATE TRIGGER IF NOT EXISTS storage_files AFTER INSERT ON attachments BEGIN
 INSERT INTO storage_daily SELECT unixepoch()/86400,user_id,length(new.data) FROM messages WHERE id=new.message_id
 ON CONFLICT(day,user_id) DO UPDATE SET bytes=bytes+excluded.bytes; END;
CREATE TRIGGER IF NOT EXISTS storage_stickers AFTER INSERT ON user_stickers BEGIN
 INSERT INTO storage_daily SELECT unixepoch()/86400,new.user_id,length(full)+length(thumb) FROM sticker_assets WHERE id=new.asset_id
 ON CONFLICT(day,user_id) DO UPDATE SET bytes=bytes+excluded.bytes; END;
CREATE TRIGGER IF NOT EXISTS storage_avatar AFTER INSERT ON avatars BEGIN
 INSERT INTO storage_daily VALUES(unixepoch()/86400,new.user_id,length(new.data))
 ON CONFLICT(day,user_id) DO UPDATE SET bytes=bytes+excluded.bytes; END;
CREATE TRIGGER IF NOT EXISTS storage_avatar_update AFTER UPDATE OF data ON avatars BEGIN
 INSERT INTO storage_daily VALUES(unixepoch()/86400,new.user_id,length(new.data))
 ON CONFLICT(day,user_id) DO UPDATE SET bytes=bytes+excluded.bytes; END;
