import assert from 'node:assert/strict'
import * as sqlite from 'node:sqlite'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupDatabase, checkDatabase, main, restoreDatabase } from '../ops/recovery.mjs'

const [nodeMajor, nodeMinor, nodePatch] = process.versions.node.split('.').map(Number)
assert.ok(
  nodeMajor > 22 || (nodeMajor === 22 && (nodeMinor > 22 || (nodeMinor === 22 && nodePatch >= 1))),
  'recovery tests require Node.js 22.22.1 or newer',
)
assert.equal(typeof sqlite.DatabaseSync, 'function')
assert.equal(typeof sqlite.backup, 'function')

const { DatabaseSync } = sqlite
const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const scratch = await mkdtemp(join(tmpdir(), 'duckytwister-recovery-test-'))
const databasePath = join(scratch, 'source', 'duckytwister.sqlite')
const backupPath = join(scratch, 'private-backup.sqlite')
const restoredDirectory = join(scratch, 'restored-data')
const confirmPrivateLocation = true
let sourceDb

async function expectContent(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const message = db
      .prepare(
        `
      SELECT m.text, m.width, m.height, m.bytes, i.thumb, i.full, r.name AS room_name, u.name AS author_name
      FROM messages m
      JOIN images i ON i.message_id = m.id
      JOIN rooms r ON r.id = m.room_id
      JOIN users u ON u.id = m.user_id
    `,
      )
      .get()
    assert.equal(message.text, 'WAL snapshot 图文 message')
    assert.equal(message.width, 96)
    assert.equal(message.height, 64)
    assert.equal(message.bytes, Buffer.byteLength('synthetic-full-webp-image'))
    assert.equal(message.room_name, '隔离测试会话')
    assert.equal(message.author_name, '隔离测试成员')
    assert.deepEqual(Buffer.from(message.thumb), Buffer.from('synthetic-thumb-webp-image'))
    assert.deepEqual(Buffer.from(message.full), Buffer.from('synthetic-full-webp-image'))
    assert.deepEqual(
      Buffer.from(db.prepare('SELECT data FROM avatars').get().data),
      Buffer.from('synthetic-profile-avatar'),
    )

    assert.equal(
      db.prepare(
        "SELECT digest FROM privacy_records JOIN users ON users.id = privacy_records.user_id WHERE name = ? AND kind = 'privacy' AND source = 'register'",
      ).get(message.author_name).digest,
      'synthetic-policy',
    )
    assert.equal(
      db.prepare('SELECT SUM(bytes) AS total FROM storage_daily').get().total,
      message.thumb.length + message.full.length + Buffer.byteLength('synthetic-profile-avatar'),
    )
    const session = db
      .prepare(
        `
      SELECT s.digest, s.expires_at, d.public_id, d.device, u.name
      FROM sessions s
      JOIN session_devices d ON d.session_digest = s.digest
      JOIN users u ON u.id = s.user_id
    `,
      )
      .get()
    assert.deepEqual(
      { ...session },
      {
        digest: 'test-session-digest',
        expires_at: 1_900_000_000_000,
        public_id: 'test-device-public-id',
        device: 'isolated-test-device',
        name: '隔离测试成员',
      },
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM members').get().count, 1)
  } finally {
    db.close()
  }
}

try {
  const sourceDirectory = join(scratch, 'source')
  await mkdir(sourceDirectory)
  sourceDb = new DatabaseSync(databasePath)
  const schemaPath = fileURLToPath(new URL('../server/schema.sql', import.meta.url))
  sourceDb.exec(await readFile(schemaPath, 'utf8'))
  sourceDb.exec(await readFile(new URL('../server/lifecycle.sql', import.meta.url), 'utf8'))

  const thumb = Buffer.from('synthetic-thumb-webp-image')
  const full = Buffer.from('synthetic-full-webp-image')
  sourceDb.exec('BEGIN IMMEDIATE')
  const userId = Number(
    sourceDb
      .prepare(
        `
      INSERT INTO users (name, name_key, avatar, gender, salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        '隔离测试成员',
        'isolated-test-member',
        7,
        'private',
        Buffer.from('synthetic-salt'),
        Buffer.from('synthetic-hash'),
        1_800_000_000_000,
      ).lastInsertRowid,
  )
  sourceDb
    .prepare(
      "INSERT INTO privacy_records (user_id,kind,version,digest,accepted_at,source) VALUES (?, 'privacy', 'test-v1', 'synthetic-policy', ?, 'register')",
    )
    .run(userId, 1_800_000_000_000)
  sourceDb
    .prepare('INSERT INTO avatars (user_id, data) VALUES (?, ?)')
    .run(userId, Buffer.from('synthetic-profile-avatar'))
  const roomId = Number(
    sourceDb
      .prepare('INSERT INTO rooms (name, cover, owner_id, code, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('隔离测试会话', 0, userId, 'isolated-room-code', 1_800_000_000_100).lastInsertRowid,
  )
  sourceDb.prepare('INSERT INTO members (room_id, user_id) VALUES (?, ?)').run(roomId, userId)
  const messageId = Number(
    sourceDb
      .prepare(
        `
      INSERT INTO messages (room_id, user_id, client_id, text, created_at, width, height, bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        roomId,
        userId,
        'isolated-client-id',
        'WAL snapshot 图文 message',
        1_800_000_000_200,
        96,
        64,
        full.length,
      ).lastInsertRowid,
  )
  sourceDb.prepare('INSERT INTO images (message_id, thumb, full) VALUES (?, ?, ?)').run(messageId, thumb, full)
  sourceDb
    .prepare('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)')
    .run('test-session-digest', userId, 1_900_000_000_000)
  sourceDb
    .prepare('INSERT INTO session_devices (session_digest, public_id, device) VALUES (?, ?, ?)')
    .run('test-session-digest', 'test-device-public-id', 'isolated-test-device')
  sourceDb.exec('COMMIT')

  const wal = await stat(databasePath + '-wal')
  assert.ok(wal.size > 32, '测试源库应包含尚未 checkpoint 的 WAL 内容')
  await expectContent(databasePath)

  const backup = await backupDatabase({ databasePath, outputPath: backupPath, confirmPrivateLocation })
  assert.ok(backup.pages > 0)
  assert.ok(backup.bytes > 0)
  await expectContent(backupPath)
  await checkDatabase(backupPath)

  await assert.rejects(
    backupDatabase({ databasePath, outputPath: backupPath, confirmPrivateLocation }),
    /已存在/,
  )
  assert.equal((await readFile(backupPath)).length, backup.bytes)

  const restored = await restoreDatabase({
    backupPath,
    outputDirectory: restoredDirectory,
    confirmPrivateLocation,
  })
  assert.equal(restored.filePath, join(restoredDirectory, 'duckytwister.sqlite'))
  await expectContent(restored.filePath)

  const cliBackupPath = join(scratch, 'cli-backup.sqlite')
  const cliRestoredDirectory = join(scratch, 'cli-restored-data')
  await assert.rejects(
    main(['backup', '--database', databasePath, '--to', join(scratch, 'without-ack.sqlite')]),
    /请先确认/,
  )
  await main(['backup', '--database', databasePath, '--to', cliBackupPath, '--ack-sensitive-private-location'])
  await main(['check', '--file', cliBackupPath])
  await main([
    'restore',
    '--from',
    cliBackupPath,
    '--to-dir',
    cliRestoredDirectory,
    '--ack-sensitive-private-location',
  ])
  await expectContent(join(cliRestoredDirectory, 'duckytwister.sqlite'))

  const occupiedDirectory = join(scratch, 'occupied-restore-target')
  await mkdir(occupiedDirectory)
  const markerPath = join(occupiedDirectory, 'keep.txt')
  await writeFile(markerPath, 'preserve existing contents')
  await assert.rejects(
    restoreDatabase({ backupPath, outputDirectory: occupiedDirectory, confirmPrivateLocation }),
    /已存在/,
  )
  assert.equal(await readFile(markerPath, 'utf8'), 'preserve existing contents')
  assert.equal(
    await stat(join(occupiedDirectory, 'duckytwister.sqlite'))
      .then(() => true)
      .catch(() => false),
    false,
  )

  const repoTarget = join(projectRoot, 'dist', 'recovery-test-must-not-exist.sqlite')
  await assert.rejects(
    backupDatabase({ databasePath, outputPath: repoTarget, confirmPrivateLocation }),
    /仓库之外/,
  )
  assert.equal(
    await stat(repoTarget)
      .then(() => true)
      .catch(() => false),
    false,
  )

  const corruptionPath = join(scratch, 'corrupt.sqlite')
  await writeFile(corruptionPath, Buffer.from('not a SQLite database'))
  await assert.rejects(checkDatabase(corruptionPath), /可能损坏/)
  const failedRestoreDirectory = join(scratch, 'must-not-be-created')
  await assert.rejects(
    restoreDatabase({
      backupPath: corruptionPath,
      outputDirectory: failedRestoreDirectory,
      confirmPrivateLocation,
    }),
    /可能损坏/,
  )
  assert.equal(
    await stat(failedRestoreDirectory)
      .then(() => true)
      .catch(() => false),
    false,
  )

  await expectContent(databasePath)
  console.log(
    'recovery isolation test passed: WAL snapshot, image/text/session round trip, integrity checks, corruption rejection, and no-overwrite guards',
  )
} finally {
  sourceDb?.close()
  await rm(scratch, { recursive: true, force: true })
}
