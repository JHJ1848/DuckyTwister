import { readFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { check, numberId, label, choice, validateClientId } from './input.js'

export function createSocial(store) {
  const { db, sql, transaction, plazaId } = store
  db.exec(readFileSync(new URL('./social.sql', import.meta.url), 'utf8'))
  let live
  function attach(transport) {
    live = transport
  }
  function access(roomId, uid, write = false) {
    if (roomId === plazaId) return { kind: 'plaza', floor: 0, role: 'member', mutedUntil: null }
    const room = sql('SELECT kind,closed FROM social_rooms WHERE room_id=?').get(roomId)
    check(room, '仅支持公共广场', 403, 'PLAZA_ONLY')
    const member = sql(
      'SELECT role,floor,muted_until AS mutedUntil FROM social_members WHERE room_id=? AND user_id=?',
    ).get(roomId, uid)
    check(!room.closed && member, '你已不在这个会话中', 403, 'NOT_MEMBER')
    if (member.mutedUntil <= Date.now()) member.mutedUntil = null
    if (write) check(!member.mutedUntil, '当前会话暂时不能发言', 403, 'MUTED')
    return { kind: room.kind, ...member }
  }
  function ids(uid) {
    return sql(
      'SELECT m.room_id id FROM social_members m JOIN social_rooms r ON r.room_id=m.room_id WHERE m.user_id=? AND r.closed=0',
    )
      .all(uid)
      .map((x) => x.id)
  }
  function audience(roomId) {
    return sql(
      'SELECT m.user_id userId,m.floor FROM social_members m JOIN social_rooms r ON r.room_id=m.room_id WHERE m.room_id=? AND r.closed=0',
    ).all(roomId)
  }
  function canModerate(roomId, uid, target) {
    const actor = access(roomId, uid)
    if (actor.kind !== 'group' || uid === target) return false
    const other = sql('SELECT role FROM social_members WHERE room_id=? AND user_id=?').get(roomId, target)
    return actor.role === 'owner' || (actor.role === 'admin' && other?.role === 'member')
  }

  const defaults = {
    signature: '',
    discoverable: true,
    allowRequests: true,
    showFriends: false,
    showLikes: false,
    showEggs: false,
    allowLikes: true,
    allowEggs: true,
    animations: true,
    sounds: true,
  }
  const quotas = { like: [10, 100, 1000], egg: [3, 20, 3000] }
  const nowDay = () => Math.floor((Date.now() + 28800000) / 86400000) * 86400000 - 28800000
  const bool = (v) => {
    check(typeof v === 'boolean')
    return v
  }
  const str = (s, n) => (s === '' ? '' : label(s, 1, n, '请检查文字长度或格式'))
  const stale = (input, current) => check(input === current, '数据已更新，请刷新后重试', 409, 'STALE_VERSION')
  const requireRole = (allowed) => check(allowed, '没有执行此操作的权限', 403, 'FORBIDDEN')
  const settings = (id) => {
    const row = sql('SELECT settings,version FROM social_settings WHERE user_id=?').get(id)
    return { ...defaults, ...(row && JSON.parse(row.settings)), version: row?.version ?? 0 }
  }
  const friends = (a, b) =>
    sql('SELECT note,folder_id AS folderId,version FROM friends WHERE user_id=? AND friend_id=?').get(a, b)
  const together = (a, b) => store.visible(a, b) && store.visible(b, a)
  const pair = (a, b) => [Math.min(a, b), Math.max(a, b)]
  const directRoom = (a, b) =>
    sql("SELECT room_id id FROM social_rooms WHERE low_id=? AND high_id=? AND kind='direct'").get(...pair(a, b))
      ?.id
  const cursor = (id) => sql('SELECT max(cursor) n FROM social_changes WHERE user_id=?').get(id).n || 0
  const targets = (rid) => audience(rid).map((x) => x.userId)
  const touch = (people, scope = 'all') => {
    for (const id of new Set(people)) {
      const seq = sql('INSERT INTO social_changes(user_id,scope) VALUES(?,?)').run(id, scope).lastInsertRowid
      sql(
        'DELETE FROM social_changes WHERE user_id=? AND cursor<(SELECT cursor FROM social_changes WHERE user_id=? ORDER BY cursor DESC LIMIT 1 OFFSET 127)',
      ).run(id, id)
      // Hooks may run inside an outer account transaction. Never emit uncommitted state.
      queueMicrotask(() => {
        if (db.isOpen && cursor(id) >= seq) live?.notify(id, { type: 'social', cursor: seq })
      })
    }
  }
  const participant = (id, viewer = id) => {
    const row = sql(
      'SELECT id,name,avatar,avatar_version avatarVersion FROM users WHERE id=? AND deleted=0 AND id>0 AND NOT EXISTS(SELECT 1 FROM bot_identity WHERE user_id=users.id)',
    ).get(id)
    if (!row) return null
    const state = together(viewer, id) ? live?.state(id) : null
    return {
      ...row,
      name: row.name.includes('@') ? '用户' + id : row.name,
      online: !!state?.online,
      status: state?.status || 'offline',
    }
  }
  const eligible = (uid, id) => {
    const user = participant(id, uid)
    check(user && together(uid, id), '成员不可用', 404, 'USER_MISSING')
    return user
  }
  const preference = (roomId, uid) =>
    sql('SELECT version,pin_order pinOrder,hidden,dnd FROM room_preferences WHERE room_id=? AND user_id=?').get(
      roomId,
      uid,
    ) || { version: 0, pinOrder: 0, hidden: 0, dnd: 0 }
  function groupCover(roomId) {
    if (!sql('SELECT 1 FROM social_auto_cover WHERE room_id=?').get(roomId)) return {}
    // Insertion order survives role and presence changes. Rejoining inserts a new row.
    const faces = sql(
      'SELECT u.id,u.avatar,u.avatar_version avatarVersion FROM social_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? AND u.deleted=0 ORDER BY m.rowid LIMIT 9',
    ).all(roomId)
    return { faces }
  }
  function describe(roomId, uid) {
    const member = access(roomId, uid)
    const p = preference(roomId, uid)
    const info = { ...member, ...p, pinned: p.pinOrder > 0, hidden: !!p.hidden, dnd: !!p.dnd }
    if (member.kind === 'direct') {
      const target = sql('SELECT user_id id FROM social_members WHERE room_id=? AND user_id<>?').get(
        roomId,
        uid,
      )?.id
      const peer = target && eligible(uid, target)
      requireRole(peer)
      return { ...info, peer, name: friends(uid, target)?.note || peer.name }
    }
    if (member.kind === 'group')
      return {
        ...info,
        ...groupCover(roomId),
        ...sql('SELECT intro,announcement,history FROM social_rooms WHERE room_id=?').get(roomId),
      }
    return info
  }
  function quota(uid, target, kind) {
    const [each, total, cooldown] = quotas[kind]
    const { used, personal, last } = sql(
      'SELECT COUNT(*) used,SUM(recipient=?) personal,MAX(created) last FROM social_actions WHERE sender=? AND kind=? AND created>=?',
    ).get(target, uid, kind, nowDay())
    const remaining = Math.max(0, Math.min(each - (personal || 0), total - used))
    return {
      remaining,
      totalRemaining: Math.max(0, total - used),
      retryAt: remaining ? (last || 0) + cooldown : nowDay() + 86400000,
    }
  }
  function profile(uid, id) {
    const user = eligible(uid, id),
      self = id === uid,
      prefs = settings(id)
    const pending = sql(
      "SELECT recipient FROM social_requests WHERE room_id IS NULL AND status='pending' AND expires>? AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?))",
    ).get(Date.now(), uid, id, id, uid)
    const relation = self
      ? 'self'
      : friends(uid, id)
        ? 'friend'
        : pending
          ? pending.recipient === uid
            ? 'incoming'
            : 'outgoing'
          : 'none'
    const stats = {}
    if (self || prefs.showFriends)
      stats.friends = sql('SELECT count(*) n FROM friends WHERE user_id=?').get(id).n
    for (const kind of ['like', 'egg']) {
      const key = kind === 'like' ? 'Likes' : 'Eggs'
      if (self || prefs['show' + key]) {
        const row = sql(
          'SELECT count(*) n,sum(created>=?) today FROM social_actions WHERE recipient=? AND kind=?',
        ).get(nowDay(), id, kind)
        stats[kind + 's'] = row.n
        stats['today' + key] = row.today || 0
      }
      if (self)
        stats['sent' + key] = sql('SELECT count(*) n FROM social_actions WHERE sender=? AND kind=?').get(
          id,
          kind,
        ).n
    }
    const { signature, allowRequests, allowLikes, allowEggs } = prefs
    return {
      user,
      signature,
      relation,
      allowRequests,
      allowLikes,
      allowEggs,
      stats,
      quota: { like: quota(uid, id, 'like'), egg: quota(uid, id, 'egg') },
    }
  }
  function search(uid, params) {
    const query = (params.get('q') || '').normalize('NFKC').trim().toLowerCase()
    check(query.length <= 100)
    const after = Number(params.get('after') || 0),
      limit = Math.min(80, numberId(params.get('limit') || 40))
    check(Number.isSafeInteger(after) && after >= 0)
    const exact = /^#?\d+$/.test(query) ? Number(query.replace('#', '')) : null
    if (exact !== null && !Number.isSafeInteger(exact)) return { users: [], more: false }
    const rows = sql(
      "SELECT u.id FROM users u LEFT JOIN social_settings s ON s.user_id=u.id WHERE u.id>? AND u.id<>? AND u.deleted=0 AND NOT EXISTS(SELECT 1 FROM bot_identity WHERE user_id=u.id) AND coalesce(json_extract(s.settings,'$.discoverable'),1)=1 AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE (user_id=? AND blocked_id=u.id) OR (blocked_id=? AND user_id=u.id)) AND ((? IS NOT NULL AND u.id=?) OR (? IS NULL AND instr(lower(CASE WHEN instr(u.name,'@') THEN '用户'||u.id ELSE u.name END),?)>0)) ORDER BY u.id LIMIT ?",
    ).all(after, uid, uid, uid, exact, exact, exact, query, limit + 1)
    return { users: rows.slice(0, limit).map((r) => participant(r.id, uid)), more: rows.length > limit }
  }
  function requestView(r, uid) {
    if (!together(r.sender, r.recipient)) return null
    const incoming = r.recipient === uid
    const user = participant(incoming ? r.sender : r.recipient, uid)
    if (!user) return null
    const base = {
      id: r.id,
      incoming,
      user,
      status: r.status === 'pending' && r.expires <= Date.now() ? 'expired' : r.status,
      createdAt: r.created,
      expiresAt: r.expires,
    }
    if (!r.room_id) return { ...base, text: r.text }
    // Past invitations must not disclose live metadata after a recipient loses access.
    const room =
      base.status === 'pending'
        ? sql(
            'SELECT name,cover,(SELECT COUNT(*) FROM members WHERE room_id=rooms.id) memberCount FROM rooms WHERE id=?',
          ).get(r.room_id)
        : sql('SELECT name,cover,member_count memberCount FROM social_invite_snapshot WHERE request_id=?').get(
            r.id,
          )
    if (!room) return null
    return {
      ...base,
      ...room,
      roomId: r.room_id,
      inviter: participant(r.sender, uid),
      user: participant(r.recipient, uid),
    }
  }
  function group(uid, roomId) {
    const { kind, role, floor } = access(roomId, uid)
    requireRole(kind === 'group')
    const detail = sql(
      'SELECT r.id roomId,r.name,r.cover,s.intro,s.announcement,s.history,s.version FROM rooms r JOIN social_rooms s ON s.room_id=r.id WHERE r.id=?',
    ).get(roomId)
    const members = sql(
      'SELECT user_id id,role,muted_until mutedUntil FROM social_members WHERE room_id=? ORDER BY user_id',
    )
      .all(roomId)
      .map((m) => ({
        ...participant(m.id, uid),
        role: m.role,
        mutedUntil: m.mutedUntil > Date.now() ? m.mutedUntil : null,
      }))
    const managing = role !== 'member'
    const invites = managing
      ? sql("SELECT * FROM social_requests WHERE room_id=? AND status='pending' AND expires>? ORDER BY id DESC")
          .all(roomId, Date.now())
          .map((r) => requestView(r, uid))
          .filter(Boolean)
      : []
    const reports = managing
      ? sql(
          'SELECT g.id,g.message_id messageId,g.reason,g.created createdAt FROM group_reports g JOIN messages m ON g.message_id=m.id WHERE g.room_id=? AND g.resolved=0 AND m.recalled=0 AND m.id>? AND m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id=?) ORDER BY g.id DESC LIMIT 100',
        ).all(roomId, floor, uid)
      : []
    const audit = managing
      ? sql(
          'SELECT id,action,actor userId,target targetId,created createdAt FROM social_audit WHERE room_id=? ORDER BY id DESC LIMIT 100',
        ).all(roomId)
      : []
    return { ...detail, ...groupCover(roomId), role, members, invites, reports, audit }
  }
  function expireRequests() {
    const expired = sql(
      "UPDATE social_requests SET status='expired' WHERE status='pending' AND expires<=? RETURNING sender,recipient",
    ).all(Date.now())
    if (expired.length) touch(expired.flatMap((x) => [x.sender, x.recipient]))
  }
  function snapshot(uid, p) {
    if (sql("SELECT 1 FROM social_requests WHERE status='pending' AND expires<=? LIMIT 1").get(Date.now()))
      transaction(expireRequests)
    const seq = cursor(uid),
      since = Number(p.get('since') || 0)
    check(Number.isSafeInteger(since) && since >= 0)
    if (p.has('since') && seq === since) return { cursor: seq, unchanged: true }
    const changed =
      since && sql('SELECT 1 FROM social_changes WHERE user_id=? AND cursor=?').get(uid, since)
        ? sql('SELECT DISTINCT scope FROM social_changes WHERE user_id=? AND cursor>?')
            .all(uid, since)
            .map((x) => x.scope)
        : ['all']
    const full = p.get('delta') !== '1' || changed.includes('all')
    const needs = (scope) => full || changed.includes(scope)
    const result = { cursor: seq, changed }
    if (needs('settings')) {
      result.settings = {
        ...settings(uid),
        guideDone: !!sql('SELECT 1 FROM social_guide WHERE user_id=?').get(uid),
      }
    }
    if (needs('friends')) {
      result.friends = sql(
        'SELECT f.friend_id id,f.note,f.folder_id folderId,f.version,m.room_id roomId FROM friends f LEFT JOIN social_rooms r ON r.low_id=min(f.user_id,f.friend_id) AND r.high_id=max(f.user_id,f.friend_id) LEFT JOIN social_members m ON m.room_id=r.room_id AND m.user_id=f.user_id WHERE f.user_id=? ORDER BY f.friend_id',
      )
        .all(uid)
        .map((f) => ({ ...participant(f.id, uid), ...f }))
      result.folders = sql('SELECT id,name,version FROM friend_folders WHERE user_id=? ORDER BY id').all(uid)
    }
    if (needs('friends') || needs('groups')) {
      const records = sql(
        "SELECT * FROM social_requests WHERE sender=? OR recipient=? ORDER BY (status='pending' AND expires>?) DESC,id DESC LIMIT 500",
      )
        .all(uid, uid, Date.now())
        .map((r) => requestView(r, uid))
        .filter(Boolean)
      result.requests = records.filter((r) => !r.roomId)
      result.invites = records.filter((r) => r.roomId)
    }
    if (needs('interactions'))
      result.recent = sql(
        'SELECT * FROM social_actions WHERE sender=? OR recipient=? ORDER BY id DESC LIMIT 50',
      )
        .all(uid, uid)
        .map((r) => {
          const incoming = r.recipient === uid,
            other = incoming ? r.sender : r.recipient
          return (
            together(uid, other) && {
              id: r.id,
              user: participant(other, uid),
              incoming,
              kind: r.kind,
              createdAt: r.created,
            }
          )
        })
        .filter(Boolean)
    if (needs('saved'))
      result.saved = sql(
        'SELECT s.room_id roomId,s.message_id messageId FROM social_saved s JOIN messages m ON m.id=s.message_id AND m.room_id=s.room_id LEFT JOIN social_members sm ON sm.room_id=s.room_id AND sm.user_id=s.user_id WHERE s.user_id=? AND m.recalled=0 AND (s.room_id=? OR m.id>sm.floor) AND m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id=?) ORDER BY s.rowid DESC',
      ).all(uid, plazaId, uid)
    return result
  }
  function audit(room, actor, action, target = null) {
    sql('INSERT INTO social_audit(room_id,actor,action,target,created) VALUES(?,?,?,?,?)').run(
      room,
      actor,
      action,
      target,
      Date.now(),
    )
  }
  function join(room, uid, role = 'member', all = false) {
    const last = sql('SELECT coalesce(max(id),0) n FROM messages WHERE room_id=?').get(room).n
    sql('INSERT INTO members(room_id,user_id,last_read_id) VALUES(?,?,?)').run(room, uid, last)
    const returning =
      all &&
      sql(
        "SELECT 1 FROM social_audit WHERE room_id=? AND ((action='leave' AND actor=?) OR (action='kick' AND target=?)) LIMIT 1",
      ).get(room, uid, uid)
    sql('INSERT INTO social_members(room_id,user_id,role,floor) VALUES(?,?,?,?)').run(
      room,
      uid,
      role,
      all && !returning ? 0 : last,
    )
  }
  function clearMember(room, uid) {
    sql('DELETE FROM mentions WHERE user_id=? AND message_id IN (SELECT id FROM messages WHERE room_id=?)').run(
      uid,
      room,
    )
    sql('DELETE FROM members WHERE room_id=? AND user_id=?').run(room, uid)
  }
  function dissolve(room) {
    const affected = targets(room)
    for (const r of sql(
      "UPDATE social_requests SET status='cancelled' WHERE room_id=? AND status='pending' RETURNING recipient",
    ).all(room))
      affected.push(r.recipient)
    sql('UPDATE social_rooms SET closed=1,version=version+1 WHERE room_id=?').run(room)
    sql('DELETE FROM mentions WHERE message_id IN (SELECT id FROM messages WHERE room_id=?)').run(room)
    sql('DELETE FROM members WHERE room_id=?').run(room)
    touch(affected, 'groups')
  }
  function onBlock(uid, target) {
    sql('DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)').run(
      uid,
      target,
      target,
      uid,
    )
    sql(
      "UPDATE social_requests SET status='cancelled' WHERE status='pending' AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?))",
    ).run(uid, target, target, uid)
    const room = directRoom(uid, target)
    if (room) {
      clearMember(room, uid)
      clearMember(room, target)
    }
    touch([uid, target])
  }
  function erase(uid) {
    for (const { id } of sql('SELECT friend_id id FROM friends WHERE user_id=?').all(uid)) onBlock(uid, id)
    for (const rid of ids(uid)) {
      if (access(rid, uid).role === 'owner') {
        const next = sql(
          "SELECT user_id id FROM social_members WHERE room_id=? AND user_id<>? ORDER BY (role='admin') DESC,user_id LIMIT 1",
        ).get(rid, uid)
        if (!next) {
          dissolve(rid)
          continue
        }
        transferOwner(rid, uid, next.id)
      }
      touch(targets(rid), 'groups')
      clearMember(rid, uid)
    }
    const others = sql('SELECT sender,recipient FROM social_requests WHERE sender=? OR recipient=?')
      .all(uid, uid)
      .map((x) => (x.sender === uid ? x.recipient : x.sender))
    touch(others)
    sql('DELETE FROM social_requests WHERE sender=? OR recipient=?').run(uid, uid)
    sql('DELETE FROM social_actions WHERE sender=? OR recipient=?').run(uid, uid)
    sql('DELETE FROM group_reports WHERE reporter=?').run(uid)
    for (const table of [
      'social_settings',
      'social_guide',
      'friend_folders',
      'social_receipts',
      'social_changes',
    ])
      sql('DELETE FROM ' + table + ' WHERE user_id=?').run(uid)
  }
  function transferOwner(room, uid, id) {
    sql("UPDATE social_members SET role='member' WHERE room_id=? AND user_id=?").run(room, uid)
    sql("UPDATE social_members SET role='owner',muted_until=NULL WHERE room_id=? AND user_id=?").run(room, id)
    sql('UPDATE rooms SET owner_id=? WHERE id=?').run(id, room)
    cancelBy(room, uid)
  }
  function cancelBy(room, uid) {
    const rows = sql(
      "UPDATE social_requests SET status='cancelled' WHERE room_id=? AND sender=? AND status='pending' RETURNING recipient",
    ).all(room, uid)
    touch(
      rows.map((r) => r.recipient),
      'groups',
    )
  }
  function createRoom(uid, name, cover) {
    return sql('INSERT INTO rooms(name,cover,owner_id,code,created_at) VALUES(?,?,?,?,?)').run(
      name,
      cover,
      uid,
      randomUUID(),
      Date.now(),
    ).lastInsertRowid
  }
  function befriend(a, b) {
    for (const [id, other] of [
      [a, b],
      [b, a],
    ]) {
      check(
        sql('SELECT count(*) n FROM friends WHERE user_id=?').get(id).n < 1000,
        '好友数量已达上限',
        409,
        'FRIEND_LIMIT',
      )
      sql('INSERT INTO friends(user_id,friend_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(id, other)
    }
  }
  function request(uid, target, text, room = null) {
    return sql(
      'INSERT INTO social_requests(sender,recipient,text,room_id,created,expires) VALUES(?,?,?,?,?,?)',
    ).run(uid, target, text, room, Date.now(), Date.now() + 7 * 86400000).lastInsertRowid
  }
  function processFriend(uid, b) {
    if (['answer', 'cancelRequest'].includes(b.action)) {
      const item = sql('SELECT * FROM social_requests WHERE id=? AND room_id IS NULL').get(numberId(b.id))
      const cancel = b.action === 'cancelRequest'
      requireRole(item && (cancel ? item.sender : item.recipient) === uid)
      const status = cancel ? 'cancelled' : bool(b.accept) ? 'accepted' : 'rejected'
      if (item.status === status) return {}
      check(item.status === 'pending' && item.expires > Date.now(), '申请已处理或过期', 409, 'REQUEST_CLOSED')
      if (status === 'accepted') {
        eligible(uid, item.sender)
        befriend(uid, item.sender)
      }
      sql('UPDATE social_requests SET status=? WHERE id=?').run(status, item.id)
      touch([item.sender, item.recipient], 'friends')
      return {}
    }
    const id = numberId(b.userId)
    check(id !== uid, '不能对自己操作')
    eligible(uid, id)
    const friend = friends(uid, id)
    if (b.action === 'request') {
      if (friend) return {}
      const old = sql(
        "SELECT * FROM social_requests WHERE room_id IS NULL AND status='pending' AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?))",
      ).get(uid, id, id, uid)
      if (old) {
        if (old.sender !== uid) {
          befriend(uid, id)
          sql("UPDATE social_requests SET status='accepted' WHERE id=?").run(old.id)
          touch([uid, id], 'friends')
        }
        return { id: old.id }
      }
      requireRole(settings(id).allowRequests)
      const key = request(uid, id, str(b.text ?? '', 120))
      touch([uid, id], 'friends')
      return { id: key }
    }
    requireRole(friend)
    if (b.action === 'deleteFriend') {
      onBlock(uid, id)
      return {}
    }
    if (b.action === 'direct') {
      let roomId = directRoom(uid, id)
      if (!roomId) {
        roomId = createRoom(uid, '私聊', 0)
        sql("INSERT INTO social_rooms(room_id,kind,low_id,high_id) VALUES(?,'direct',?,?)").run(
          roomId,
          ...pair(uid, id),
        )
      }
      if (!sql('SELECT 1 FROM social_members WHERE room_id=? AND user_id=?').get(roomId, uid)) {
        join(roomId, uid)
        join(roomId, id)
        touch([uid, id])
      }
      if (
        sql(
          'UPDATE room_preferences SET hidden=0,version=version+1 WHERE room_id=? AND user_id=? AND hidden=1',
        ).run(roomId, uid).changes
      )
        touch([uid], 'rooms')
      return { roomId }
    }
    if (b.action === 'friend') {
      stale(b.version, friend.version)
      const folder =
        b.folderId === undefined ? friend.folderId : b.folderId === null ? null : numberId(b.folderId)
      if (folder) requireRole(sql('SELECT 1 FROM friend_folders WHERE user_id=? AND id=?').get(uid, folder))
      sql('UPDATE friends SET version=version+1,note=?,folder_id=? WHERE user_id=? AND friend_id=?').run(
        str(b.note ?? friend.note, 40),
        folder,
        uid,
        id,
      )
      touch([uid], 'friends')
      return { version: friend.version + 1 }
    }
    if (b.action === 'interact') {
      const kind = b.kind
      check(kind === 'like' || kind === 'egg')
      requireRole(settings(id)[kind === 'like' ? 'allowLikes' : 'allowEggs'])
      const q = quota(uid, id, kind)
      check(q.remaining > 0, '今日互动次数已用完', 429, 'QUOTA_EXCEEDED')
      check(q.retryAt <= Date.now(), '请稍后再试', 429, 'COOLDOWN')
      const event = sql('INSERT INTO social_actions(sender,recipient,kind,created) VALUES(?,?,?,?)').run(
        uid,
        id,
        kind,
        Date.now(),
      ).lastInsertRowid
      touch([uid, id], 'interactions')
      return { id: event }
    }
    check(false)
  }
  async function route({ method, path, uid, readJson, rate, searchParams: p = new URLSearchParams() }) {
    if (method === 'GET') {
      if (path === '/api/social') return snapshot(uid, p)
      if (path === '/api/social/creation') {
        const id = p.get('clientId')
        validateClientId(id)
        const row = sql('SELECT result FROM social_receipts WHERE user_id=? AND client_id=?').get(uid, id)
        const receipt = row && JSON.parse(row.result)
        return receipt?.createdGroup ? { ...receipt, replay: true } : { ok: false }
      }
      if (path === '/api/social/search') return search(uid, p)
      if (path === '/api/social/profile') return profile(uid, numberId(p.get('userId')))
      if (path === '/api/social/group') return group(uid, numberId(p.get('roomId')))
    }
    check(method === 'POST' && path === '/api/social', '接口不存在', 404, 'NOT_FOUND')
    const b = await readJson()
    check(b && typeof b === 'object' && typeof b.action === 'string')
    validateClientId(b.clientId)
    const digest = createHash('sha256').update(JSON.stringify(b)).digest('hex')
    return transaction(() => {
      const prior = sql('SELECT digest,result FROM social_receipts WHERE user_id=? AND client_id=?').get(
        uid,
        b.clientId,
      )
      if (prior) {
        check(prior.digest === digest, '请求编号不能重复使用', 409, 'IDEMPOTENCY_CONFLICT')
        return { ...JSON.parse(prior.result), replay: true }
      }
      rate?.('social-write:' + uid, 120)
      if (['request', 'invite', 'createGroup'].includes(b.action)) rate?.('social-invite:' + uid, 20)
      expireRequests()
      let value
      if (
        ['request', 'answer', 'cancelRequest', 'friend', 'direct', 'deleteFriend', 'interact'].includes(
          b.action,
        )
      )
        value = processFriend(uid, b)
      else if (b.action === 'guideDone') {
        if (sql('INSERT OR IGNORE INTO social_guide VALUES (?,?)').run(uid, Date.now()).changes)
          touch([uid], 'settings')
        value = { guideDone: true }
      } else if (
        ['createFolder', 'renameFolder', 'deleteFolder', 'room', 'pins', 'save', 'settings'].includes(b.action)
      )
        value = configure(uid, b)
      else value = changeGroup(uid, b)
      const result = { ok: true, ...value, cursor: cursor(uid) }
      sql('INSERT INTO social_receipts VALUES(?,?,?,?,?)').run(
        uid,
        b.clientId,
        digest,
        JSON.stringify(result),
        Date.now(),
      )
      return result
    })
  }
  function invite(uid, room, users, partial = false) {
    check(Array.isArray(users) && users.length <= 50, '一次最多邀请 50 人')
    const people = []
    let failed = 0
    for (const id of new Set(users.map(numberId))) {
      if (sql('SELECT 1 FROM social_members WHERE room_id=? AND user_id=?').get(room, id)) continue
      if (partial && (!friends(uid, id) || !together(uid, id) || !participant(id, uid))) {
        failed++
        continue
      }
      if (!partial) {
        eligible(uid, id)
        requireRole(friends(uid, id))
      }
      if (
        sql("SELECT 1 FROM social_requests WHERE room_id=? AND recipient=? AND status='pending'").get(room, id)
      )
        continue
      const requestId = request(uid, id, '', room)
      sql(
        'INSERT INTO social_invite_snapshot SELECT ?,name,cover,(SELECT COUNT(*) FROM members WHERE room_id=rooms.id) FROM rooms WHERE id=?',
      ).run(requestId, room)
      people.push(id)
      audit(room, uid, 'invite', id)
    }
    touch(people, 'groups')
    return { invited: people.length, failed }
  }
  function changeGroup(uid, b) {
    const op = b.action
    if (op === 'createGroup') {
      const history = b.history ?? 'since'
      check(history === 'since' || history === 'all')
      const start = performance.now()
      const fallback = b.name == null || (typeof b.name === 'string' && !b.name.trim())
      const name = fallback ? (participant(uid)?.name || '我') + '的群聊' : b.name
      const roomId = createRoom(uid, label(name, 1, 40, '请填写群名称'), choice(b.cover ?? 0, 9))
      sql("INSERT INTO social_rooms(room_id,kind,intro,announcement,history) VALUES(?,'group',?,?,?)").run(
        roomId,
        str(b.intro ?? '', 240),
        str(b.announcement ?? '', 800),
        history,
      )
      if (b.autoCover === undefined ? b.cover == null : bool(b.autoCover))
        sql('INSERT INTO social_auto_cover VALUES(?)').run(roomId)
      join(roomId, uid, 'owner')
      audit(roomId, uid, op)
      const ready = performance.now()
      const invitations = invite(uid, roomId, b.userIds ?? [], true)
      check(!invitations.failed || invitations.invited, '暂无可邀请的好友', 409, 'NO_ELIGIBLE_FRIENDS')
      touch([uid], 'groups')
      const timing = { createMs: ready - start, inviteMs: performance.now() - ready }
      return { createdGroup: true, roomId, version: 1, ...invitations, timing }
    }
    if (op === 'answerInvite' || op === 'cancelInvite') {
      const item = sql('SELECT * FROM social_requests WHERE id=? AND room_id IS NOT NULL').get(numberId(b.id))
      requireRole(item)
      const roomId = item.room_id,
        cancel = op === 'cancelInvite'
      if (cancel) requireRole(access(roomId, uid).role !== 'member')
      else requireRole(item.recipient === uid)
      const status = cancel ? 'cancelled' : bool(b.accept) ? 'accepted' : 'rejected'
      if (item.status === status) return {}
      check(item.status === 'pending' && item.expires > Date.now(), '邀请已处理或过期', 409, 'INVITE_CLOSED')
      if (status === 'accepted') {
        eligible(uid, item.sender)
        const from = access(roomId, item.sender)
        requireRole(from.kind === 'group' && from.role !== 'member' && friends(item.sender, uid))
        check(targets(roomId).length < 500, '群成员已满', 409, 'GROUP_FULL')
        const { history } = sql('SELECT history FROM social_rooms WHERE room_id=?').get(roomId)
        join(roomId, uid, 'member', history === 'all')
      }
      sql('UPDATE social_requests SET status=? WHERE id=?').run(status, item.id)
      audit(roomId, uid, status, item.recipient)
      touch([...targets(roomId), item.recipient], 'groups')
      return status === 'accepted' ? { roomId } : {}
    }
    const room = numberId(b.roomId)
    const { kind, role } = access(room, uid)
    requireRole(kind === 'group')
    const current = sql(
      'SELECT s.*,r.name,r.cover FROM social_rooms s JOIN rooms r ON s.room_id=r.id WHERE room_id=?',
    ).get(room)
    const audienceIds = targets(room)
    let target = null,
      version = current.version
    if (op === 'report') {
      const messageId = numberId(b.messageId)
      const author = store.requireMessage(room, messageId, uid).userId
      check(author !== uid, '不能举报自己的消息')
      const result = sql(
        'INSERT OR IGNORE INTO group_reports(room_id,message_id,reporter,reason,created) VALUES(?,?,?,?,?)',
      ).run(room, messageId, uid, label(b.reason, 2, 200, '请填写举报原因'), Date.now())
      check(result.changes, '已举报过这条消息', 409, 'REPORTED')
      touch(
        sql("SELECT user_id id FROM social_members WHERE room_id=? AND role<>'member'")
          .all(room)
          .map((x) => x.id),
        'groups',
      )
      return {}
    }
    if (op === 'leave') {
      check(role !== 'owner', '请先转让群主或解散群聊', 403, 'OWNER_REQUIRED')
      cancelBy(room, uid)
      clearMember(room, uid)
    } else {
      requireRole(role !== 'member')
      if (['transfer', 'role', 'dissolve'].includes(op)) requireRole(role === 'owner')
      if (['editGroup', 'role', 'transfer', 'dissolve'].includes(op)) stale(b.version, current.version)
      switch (op) {
        case 'invite':
          invite(uid, room, b.userIds)
          break
        case 'editGroup': {
          check(b.history === undefined || b.history === current.history, '建群后不能更改历史范围')
          if (b.autoCover !== undefined || b.cover !== undefined) {
            if (b.autoCover !== undefined && bool(b.autoCover))
              sql('INSERT OR IGNORE INTO social_auto_cover VALUES(?)').run(room)
            else sql('DELETE FROM social_auto_cover WHERE room_id=?').run(room)
          }
          sql('UPDATE rooms SET name=?,cover=? WHERE id=?').run(
            label(b.name ?? current.name, 1, 40, '请填写群名称'),
            choice(b.cover ?? current.cover, 9),
            room,
          )
          sql('UPDATE social_rooms SET intro=?,announcement=? WHERE room_id=?').run(
            str(b.intro ?? current.intro, 240),
            str(b.announcement ?? current.announcement, 800),
            room,
          )
          break
        }
        case 'resolveReport': {
          const item = sql(
            'SELECT message_id id FROM group_reports WHERE room_id=? AND id=? AND resolved=0',
          ).get(room, numberId(b.id))
          requireRole(item)
          const { userId } = store.requireMessage(room, item.id, uid)
          requireRole(canModerate(room, uid, userId))
          sql('UPDATE group_reports SET resolved=1 WHERE id=?').run(b.id)
          break
        }
        case 'dissolve':
          audit(room, uid, op)
          dissolve(room)
          return {}
        case 'kick':
        case 'role':
        case 'transfer':
        case 'mute': {
          target = numberId(b.userId)
          requireRole(target !== uid && audienceIds.includes(target) && canModerate(room, uid, target))
          if (op === 'kick') {
            cancelBy(room, target)
            clearMember(room, target)
          } else if (op === 'role') {
            check(['admin', 'member'].includes(b.role))
            if (b.role === 'member') cancelBy(room, target)
            sql(
              "UPDATE social_members SET role=?,muted_until=CASE WHEN ?='admin' THEN NULL ELSE muted_until END WHERE room_id=? AND user_id=?",
            ).run(b.role, b.role, room, target)
          } else if (op === 'transfer') transferOwner(room, uid, target)
          else {
            const minutes = choice(b.minutes, 10080)
            sql('UPDATE social_members SET muted_until=? WHERE room_id=? AND user_id=?').run(
              minutes ? Date.now() + minutes * 60000 : null,
              room,
              target,
            )
          }
          break
        }
        default:
          check(false, '不支持的操作')
      }
    }
    if (['editGroup', 'role', 'transfer', 'kick', 'leave'].includes(op)) {
      sql('UPDATE social_rooms SET version=version+1 WHERE room_id=?').run(room)
      version++
    }
    audit(room, uid, op, target)
    touch(audienceIds, 'groups')
    return { version }
  }
  function writePrefs(uid, room, version, patch) {
    store.requireMember(room, uid)
    const old = preference(room, uid)
    stale(version, old.version)
    let order = patch.pinOrder ?? old.pinOrder
    if (patch.pinned !== undefined) {
      order = bool(patch.pinned)
        ? old.pinOrder ||
          sql('SELECT coalesce(max(pin_order),0)+1 n FROM room_preferences WHERE user_id=?').get(uid).n
        : 0
    }
    const hidden = patch.hidden === undefined ? old.hidden : +bool(patch.hidden),
      dnd = patch.dnd === undefined ? old.dnd : +bool(patch.dnd)
    if (hidden) order = 0
    sql(
      'INSERT INTO room_preferences(room_id,user_id,version,pin_order,hidden,dnd) VALUES(?,?,?,?,?,?) ON CONFLICT(room_id,user_id) DO UPDATE SET version=excluded.version,pin_order=excluded.pin_order,hidden=excluded.hidden,dnd=excluded.dnd',
    ).run(room, uid, version + 1, order, hidden, dnd)
    return version + 1
  }
  function configure(uid, b) {
    const op = b.action
    if (op === 'settings') {
      const { version, ...prefs } = settings(uid)
      stale(b.version, version)
      for (const key of Object.keys(defaults)) {
        if (b[key] !== undefined) prefs[key] = key === 'signature' ? str(b[key], 100) : bool(b[key])
      }
      sql(
        'INSERT INTO social_settings(user_id,settings,version) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET settings=excluded.settings,version=excluded.version',
      ).run(uid, JSON.stringify(prefs), version + 1)
      touch([uid], 'settings')
      return { version: version + 1 }
    }
    if (op === 'save') {
      const rid = numberId(b.roomId),
        id = numberId(b.messageId)
      if (bool(b.saved)) {
        store.requireMember(rid, uid)
        store.requireMessage(rid, id, uid)
        sql('INSERT OR IGNORE INTO social_saved(user_id,room_id,message_id) VALUES(?,?,?)').run(uid, rid, id)
      } else sql('DELETE FROM social_saved WHERE user_id=? AND room_id=? AND message_id=?').run(uid, rid, id)
      touch([uid], 'saved')
      return {}
    }
    if (op === 'room') {
      const version = writePrefs(uid, numberId(b.roomId), b.version, {
        pinned: b.pinned,
        dnd: b.dnd,
        hidden: b.hidden,
      })
      touch([uid], 'rooms')
      return { version }
    }
    if (op === 'pins') {
      check(Array.isArray(b.rooms) && b.rooms.length > 0 && b.rooms.length <= 200)
      const selected = new Set(b.rooms.map((x) => numberId(x?.roomId)))
      check(selected.size === b.rooms.length)
      const pinned = sql('SELECT room_id id FROM room_preferences WHERE user_id=? AND pin_order>0').all(uid)
      stale(
        pinned.every((x) => selected.has(x.id)),
        true,
      )
      b.rooms.forEach((x, i) =>
        writePrefs(uid, numberId(x.roomId), x.version, { pinOrder: i + 1, hidden: false }),
      )
      touch([uid], 'rooms')
      return {}
    }
    const name = op === 'deleteFolder' ? null : label(b.name, 1, 24, '请填写分组名称')
    const id = op === 'createFolder' ? 0 : numberId(b.id)
    if (name)
      check(
        !sql('SELECT 1 FROM friend_folders WHERE user_id=? AND name=? AND id<>?').get(uid, name, id),
        '分组名称重复',
        409,
        'DUPLICATE_FOLDER',
      )
    let result
    if (op === 'createFolder') {
      check(sql('SELECT count(*) n FROM friend_folders WHERE user_id=?').get(uid).n < 100, '分组数量已达上限')
      result = {
        id: sql('INSERT INTO friend_folders(user_id,name) VALUES(?,?)').run(uid, name).lastInsertRowid,
        version: 1,
      }
    } else {
      const folder = sql('SELECT version FROM friend_folders WHERE user_id=? AND id=?').get(uid, id)
      requireRole(folder)
      stale(b.version, folder.version)
      if (op === 'deleteFolder') {
        sql('UPDATE friends SET folder_id=NULL,version=version+1 WHERE folder_id=? AND user_id=?').run(id, uid)
        sql('DELETE FROM friend_folders WHERE id=?').run(id)
        result = {}
      } else {
        sql('UPDATE friend_folders SET name=?,version=version+1 WHERE id=?').run(name, id)
        result = { version: folder.version + 1 }
      }
    }
    touch([uid], 'friends')
    return result
  }
  return { attach, access, ids, audience, canModerate, describe, erase, onBlock, route, audit }
}
