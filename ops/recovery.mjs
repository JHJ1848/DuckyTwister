import { constants as fsConstants } from 'node:fs'
import * as sqlite from 'node:sqlite'
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const privateAck = '--ack-sensitive-private-location'

function versionAtLeast(actual, minimum) {
  for (let index = 0; index < minimum.length; index++) {
    const part = actual[index] ?? 0
    if (part > minimum[index]) return true
    if (part < minimum[index]) return false
  }
  return true
}

function requireRecoveryRuntime() {
  const current = process.versions.node.split('.').map(Number)
  if (!versionAtLeast(current, [22, 22, 1])) {
    throw new Error('备份与恢复工具要求 Node.js 22.22.1 或更高版本')
  }
  if (typeof sqlite.DatabaseSync !== 'function' || typeof sqlite.backup !== 'function') {
    throw new Error('当前 Node.js 未提供 node:sqlite 的 DatabaseSync/backup API，无法执行备份与恢复')
  }
}

function absolutePath(value, label) {
  if (!value || !isAbsolute(value)) throw new Error(`${label}必须使用绝对路径`)
  return resolve(value)
}

function within(parent, candidate) {
  const rel = relative(parent, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

async function assertOutsideProject(directory, label) {
  const [root, canonicalDirectory] = await Promise.all([realpath(projectRoot), realpath(directory)])
  if (within(root, canonicalDirectory)) {
    throw new Error(`${label}必须放在项目仓库之外；SQLite 备份不应进入仓库、dist 或发布包`)
  }
  return canonicalDirectory
}

async function existingFile(value, label) {
  const unresolved = absolutePath(value, label)
  const parent = await realpath(dirname(unresolved))
  const filePath = join(parent, basename(unresolved))
  const info = await lstat(filePath)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${label}必须是普通文件，不能是目录或符号链接`)
  return filePath
}

async function newFileTarget(value, label) {
  const unresolved = absolutePath(value, label)
  const parent = await realpath(dirname(unresolved))
  const filePath = join(parent, basename(unresolved))
  try {
    await lstat(filePath)
    throw new Error(`${label}已存在；为避免覆盖，操作已停止`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return filePath
}

async function newDirectoryTarget(value, label) {
  const unresolved = absolutePath(value, label)
  const parent = await realpath(dirname(unresolved))
  const directoryPath = join(parent, basename(unresolved))
  try {
    await lstat(directoryPath)
    throw new Error(`${label}已存在；恢复只允许写入新目录`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return directoryPath
}

async function requirePrivateDestination(path, label, confirmed) {
  if (confirmed !== true) throw new Error(`请先确认${label}是安全的非公开位置，再添加 ${privateAck}`)
  await assertOutsideProject(dirname(path), label)
}

function integrityFailure(message) {
  return new Error(`SQLite 完整性校验失败，文件可能损坏：${message}`)
}

export async function checkDatabase(value) {
  requireRecoveryRuntime()
  const filePath = await existingFile(value, '待校验文件')
  let db
  try {
    db = new sqlite.DatabaseSync(filePath, { readOnly: true })
    const integrity = db.prepare('PRAGMA integrity_check').all()
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      const details = integrity
        .slice(0, 5)
        .map((row) => row.integrity_check ?? Object.values(row)[0])
        .join('；')
      throw integrityFailure(details || '未返回有效结果')
    }
    const foreignKeyIssue = db.prepare('PRAGMA foreign_key_check').get()
    if (foreignKeyIssue) {
      throw integrityFailure(`外键不一致：表 ${foreignKeyIssue.table}，rowid ${foreignKeyIssue.rowid ?? '无'}`)
    }
    const pages = db.prepare('PRAGMA page_count').get().page_count
    const bytes = (await stat(filePath)).size
    return { filePath, pages, bytes }
  } catch (error) {
    if (error.message.startsWith('SQLite 完整性校验失败')) throw error
    throw integrityFailure(error.message)
  } finally {
    db?.close()
  }
}

async function publishWithoutOverwrite(stagedPath, outputPath) {
  try {
    await link(stagedPath, outputPath)
    return
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('备份目标已存在；为避免覆盖，操作已停止')
    if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL'].includes(error.code)) throw error
  }

  try {
    await copyFile(stagedPath, outputPath, fsConstants.COPYFILE_EXCL)
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('备份目标已存在；为避免覆盖，操作已停止')
    throw new Error(`备份文件发布失败；目标可能是不完整文件，请勿使用：${error.message}`)
  }
}

export async function backupDatabase({ databasePath, outputPath, confirmPrivateLocation }) {
  requireRecoveryRuntime()
  const sourcePath = await existingFile(databasePath, '源数据库')
  const targetPath = await newFileTarget(outputPath, '备份目标')
  await requirePrivateDestination(targetPath, '备份目标', confirmPrivateLocation)

  const stagingDirectory = await mkdtemp(join(dirname(targetPath), '.duckytwister-backup-'))
  const stagedPath = join(stagingDirectory, 'snapshot.sqlite')
  let sourceDb
  try {
    sourceDb = new sqlite.DatabaseSync(sourcePath, { readOnly: true })
    const pages = await sqlite.backup(sourceDb, stagedPath)
    sourceDb.close()
    sourceDb = undefined

    if (process.platform !== 'win32') await chmod(stagedPath, 0o600)
    const stagedCheck = await checkDatabase(stagedPath)
    await publishWithoutOverwrite(stagedPath, targetPath)
    const finalCheck = await checkDatabase(targetPath)
    return { ...finalCheck, pages, stagedPages: stagedCheck.pages }
  } finally {
    sourceDb?.close()
    await unlink(stagedPath).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rmdir(stagingDirectory).catch((error) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
    })
  }
}

export async function restoreDatabase({ backupPath, outputDirectory, confirmPrivateLocation }) {
  requireRecoveryRuntime()
  const sourcePath = await existingFile(backupPath, '备份文件')
  await assertOutsideProject(dirname(sourcePath), '备份文件')
  const sourceCheck = await checkDatabase(sourcePath)
  const targetDirectory = await newDirectoryTarget(outputDirectory, '恢复目录')
  await requirePrivateDestination(targetDirectory, '恢复目录', confirmPrivateLocation)

  await mkdir(targetDirectory, { mode: 0o700 })
  const restoredPath = join(targetDirectory, 'duckytwister.sqlite')
  let sourceDb
  try {
    sourceDb = new sqlite.DatabaseSync(sourcePath, { readOnly: true })
    const pages = await sqlite.backup(sourceDb, restoredPath)
    sourceDb.close()
    sourceDb = undefined
    if (process.platform !== 'win32') await chmod(restoredPath, 0o600)
    const restoredCheck = await checkDatabase(restoredPath)
    return { ...restoredCheck, pages, sourceBytes: sourceCheck.bytes }
  } finally {
    sourceDb?.close()
  }
}

function parseFlags(args, valueFlags, booleanFlags = []) {
  const options = new Map()
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]
    if (booleanFlags.includes(flag)) {
      if (options.has(flag)) throw new Error(`参数重复：${flag}`)
      options.set(flag, true)
      continue
    }
    if (!valueFlags.includes(flag)) throw new Error(`未知参数：${flag}`)
    if (options.has(flag)) throw new Error(`参数重复：${flag}`)
    const value = args[++index]
    if (!value || value.startsWith('--')) throw new Error(`${flag}需要一个值`)
    options.set(flag, value)
  }
  return options
}

function requireFlag(options, flag) {
  const value = options.get(flag)
  if (value === undefined) throw new Error(`缺少参数 ${flag}`)
  return value
}

function usage() {
  return `Ducky Twister SQLite 恢复工具（Node.js 22.22.1+）

用法：
  node ops/recovery.mjs backup --database <数据库绝对路径> --to <新备份文件绝对路径> ${privateAck}
  node ops/recovery.mjs check --file <备份文件绝对路径>
  node ops/recovery.mjs restore --from <备份文件绝对路径> --to-dir <新目录绝对路径> ${privateAck}

备份与恢复目录必须位于仓库外。恢复不会替换已有数据库或目录。`
}

async function requirePrivateFile(value, label) {
  const filePath = await existingFile(value, label)
  await assertOutsideProject(dirname(filePath), label)
  return filePath
}

export async function main(args = process.argv.slice(2)) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === '-h') {
    console.log(usage())
    return
  }

  if (command === 'backup') {
    const options = parseFlags(rest, ['--database', '--to'], [privateAck])
    const result = await backupDatabase({
      databasePath: requireFlag(options, '--database'),
      outputPath: requireFlag(options, '--to'),
      confirmPrivateLocation: options.get(privateAck) === true,
    })
    console.log(`在线快照已完成并校验：${result.filePath}`)
    console.log(
      `页数 ${result.pages}，文件 ${result.bytes} 字节；integrity_check 与 foreign_key_check 均通过。`,
    )
    return
  }

  if (command === 'check') {
    const options = parseFlags(rest, ['--file'])
    const filePath = await requirePrivateFile(requireFlag(options, '--file'), '备份文件')
    const result = await checkDatabase(filePath)
    console.log(`完整性校验通过：${result.filePath}`)
    console.log(
      `页数 ${result.pages}，文件 ${result.bytes} 字节；integrity_check 与 foreign_key_check 均通过。`,
    )
    return
  }

  if (command === 'restore') {
    const options = parseFlags(rest, ['--from', '--to-dir'], [privateAck])
    const result = await restoreDatabase({
      backupPath: requireFlag(options, '--from'),
      outputDirectory: requireFlag(options, '--to-dir'),
      confirmPrivateLocation: options.get(privateAck) === true,
    })
    console.log(`已恢复到新目录并校验：${result.filePath}`)
    console.log(
      `页数 ${result.pages}，文件 ${result.bytes} 字节；integrity_check 与 foreign_key_check 均通过。`,
    )
    console.log('原数据库和备份文件均未替换或删除。')
    return
  }

  throw new Error(`未知命令：${command}\n\n${usage()}`)
}

// systemd installations invoke the CLI through a "current" release symlink.
if (process.argv[1] && fileURLToPath(import.meta.url) === (await realpath(process.argv[1]).catch(() => null))) {
  try {
    await main()
  } catch (error) {
    console.error(`恢复工具失败：${error.message}`)
    process.exitCode = 1
  }
}
