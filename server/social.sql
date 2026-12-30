CREATE TABLE IF NOT EXISTS room_delivery(room_id INTEGER NOT NULL,user_id INTEGER NOT NULL,delivered_id INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(room_id,user_id),FOREIGN KEY(room_id,user_id) REFERENCES members(room_id,user_id) ON DELETE CASCADE) STRICT;
CREATE TABLE IF NOT EXISTS social_rooms (
 room_id INTEGER PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('direct','group')),
 low_id INTEGER REFERENCES users(id),high_id INTEGER REFERENCES users(id),
 intro TEXT NOT NULL DEFAULT '',announcement TEXT NOT NULL DEFAULT '',
 history TEXT NOT NULL DEFAULT 'since' CHECK(history IN ('since','all')),
 version INTEGER NOT NULL DEFAULT 1,closed INTEGER NOT NULL DEFAULT 0,
 CHECK((kind='direct' AND low_id IS NOT NULL AND high_id IS NOT NULL AND low_id<high_id) OR (kind='group' AND low_id IS NULL AND high_id IS NULL)),
 UNIQUE(low_id,high_id)
) STRICT;
-- Existing numeric covers (including 0) stay explicit until the owner opts in.
CREATE TABLE IF NOT EXISTS social_auto_cover (
 room_id INTEGER PRIMARY KEY REFERENCES social_rooms(room_id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS social_members (
 room_id INTEGER NOT NULL REFERENCES social_rooms(room_id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('owner','admin','member')),
 floor INTEGER NOT NULL DEFAULT 0, muted_until INTEGER,
 PRIMARY KEY(room_id,user_id),
 FOREIGN KEY(room_id,user_id) REFERENCES members(room_id,user_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS social_member_rooms ON social_members(user_id,room_id);
CREATE UNIQUE INDEX IF NOT EXISTS social_one_owner ON social_members(room_id) WHERE role='owner';
CREATE TABLE IF NOT EXISTS social_settings (
 user_id INTEGER PRIMARY KEY REFERENCES users(id),settings TEXT NOT NULL,version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS social_guide (
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,completed INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS friend_folders (
 id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),name TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,UNIQUE(user_id,name)
) STRICT;
CREATE TABLE IF NOT EXISTS friends (
 user_id INTEGER NOT NULL REFERENCES users(id),friend_id INTEGER NOT NULL REFERENCES users(id),
 note TEXT NOT NULL DEFAULT '',folder_id INTEGER REFERENCES friend_folders(id) ON DELETE SET NULL,version INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(user_id,friend_id),CHECK(user_id<>friend_id)
) STRICT;
CREATE INDEX IF NOT EXISTS friend_reverse ON friends(friend_id,user_id);
CREATE TABLE IF NOT EXISTS social_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT,sender INTEGER NOT NULL REFERENCES users(id),recipient INTEGER NOT NULL REFERENCES users(id),
 room_id INTEGER REFERENCES social_rooms(room_id) ON DELETE CASCADE,text TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL,expires INTEGER NOT NULL,CHECK(sender<>recipient)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS pending_friend ON social_requests(min(sender,recipient),max(sender,recipient)) WHERE room_id IS NULL AND status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS pending_group ON social_requests(room_id,recipient) WHERE room_id IS NOT NULL AND status='pending';
CREATE INDEX IF NOT EXISTS social_sent ON social_requests(sender,id);
CREATE INDEX IF NOT EXISTS social_received ON social_requests(recipient,id);
CREATE INDEX IF NOT EXISTS request_expiry ON social_requests(expires) WHERE status='pending';
CREATE TABLE IF NOT EXISTS social_invite_snapshot (
 request_id INTEGER PRIMARY KEY REFERENCES social_requests(id) ON DELETE CASCADE,
 name TEXT NOT NULL, cover INTEGER NOT NULL, member_count INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS room_preferences (
 room_id INTEGER NOT NULL,user_id INTEGER NOT NULL,version INTEGER NOT NULL DEFAULT 1,pin_order INTEGER NOT NULL DEFAULT 0,
 hidden INTEGER NOT NULL DEFAULT 0,dnd INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(room_id,user_id),
 FOREIGN KEY(room_id,user_id) REFERENCES members(room_id,user_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS social_pins ON room_preferences(user_id,pin_order);
CREATE TRIGGER IF NOT EXISTS social_unhide AFTER INSERT ON messages BEGIN
 UPDATE room_preferences SET hidden=0,version=version+1 WHERE room_id=NEW.room_id AND hidden=1 AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE user_id=room_preferences.user_id AND blocked_id=NEW.user_id);
END;
CREATE TABLE IF NOT EXISTS social_actions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,sender INTEGER NOT NULL REFERENCES users(id),recipient INTEGER NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL CHECK(kind IN ('like','egg')),created INTEGER NOT NULL,CHECK(sender<>recipient)
) STRICT;
CREATE INDEX IF NOT EXISTS interactions_sent ON social_actions(sender,kind,created,recipient);
CREATE INDEX IF NOT EXISTS interactions_received ON social_actions(recipient,kind,created);
CREATE TABLE IF NOT EXISTS social_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,room_id INTEGER NOT NULL REFERENCES social_rooms(room_id) ON DELETE CASCADE,
 actor INTEGER NOT NULL,action TEXT NOT NULL,target INTEGER,created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS group_audit ON social_audit(room_id,id);
CREATE TABLE IF NOT EXISTS group_reports (
 id INTEGER PRIMARY KEY AUTOINCREMENT,room_id INTEGER NOT NULL REFERENCES social_rooms(room_id) ON DELETE CASCADE,
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,reporter INTEGER NOT NULL,reason TEXT NOT NULL,
 created INTEGER NOT NULL,resolved INTEGER NOT NULL DEFAULT 0, UNIQUE(message_id,reporter)
) STRICT;
CREATE TABLE IF NOT EXISTS social_saved (
 user_id INTEGER NOT NULL,room_id INTEGER NOT NULL,message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id,message_id),FOREIGN KEY(room_id,user_id) REFERENCES members(room_id,user_id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER IF NOT EXISTS social_unsave AFTER UPDATE OF recalled ON messages WHEN NEW.recalled=1 BEGIN
 DELETE FROM social_saved WHERE message_id=NEW.id;
END;
CREATE INDEX IF NOT EXISTS social_saved_message ON social_saved(message_id);
CREATE TABLE IF NOT EXISTS social_changes (
 cursor INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,scope TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS social_sync ON social_changes(user_id,cursor);
CREATE TRIGGER IF NOT EXISTS social_saved_removed AFTER DELETE ON social_saved BEGIN
 INSERT INTO social_changes(user_id,scope) VALUES(OLD.user_id,'saved');
END;
CREATE TABLE IF NOT EXISTS social_receipts (
 user_id INTEGER NOT NULL,client_id TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(user_id,client_id)
) STRICT;
CREATE INDEX IF NOT EXISTS social_receipt_expiry ON social_receipts(created);
