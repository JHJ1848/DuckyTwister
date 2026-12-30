// Offline or mounted filesystem only. The hash of a signed bundle must come from
// the trusted build job, never from the uploaded folder itself.
import { parseArgs } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import {
  mkdir,
  lstat,
  readFile,
  writeFile,
  copyFile,
  unlink,
  rename,
  readdir,
  open,
  realpath,
} from 'node:fs/promises'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const branches = ['stable', 'beta', 'dev']
const platforms = ['windows', 'android']
function requireThat(test, reason = '版本或清单无效') {
  if (!test) throw Error(reason)
}
const plain = (obj) => obj && typeof obj === 'object' && !Array.isArray(obj)
async function file(path, size) {
  const info = await lstat(path)
  requireThat(info.isFile() && (!size || info.size === size), '资源缺失或大小不符')
  return info
}
async function json(path, digest) {
  requireThat((await file(path)).size <= 65536)
  const data = await readFile(path)
  if (digest)
    requireThat(
      createHash('sha256').update(data).digest('hex') === digest.toLowerCase(),
      '离线清单与构建端摘要不符',
    )
  return JSON.parse(data)
}
async function verify(path, row) {
  await file(path, row.size)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  requireThat(hash.digest('hex') === row.sha256, '安装包 SHA-256 校验失败')
}
async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw e
  }
}
async function atomic(path, value) {
  const data = JSON.stringify(value, null, 2) + '\n'
  requireThat(Buffer.byteLength(data) <= 65536, '清单过大')
  const temp = path + '.' + randomUUID() + '.partial'
  const fd = await open(temp, 'wx', 0o644)
  try {
    await fd.writeFile(data)
    await fd.sync()
  } finally {
    await fd.close()
  }
  await rename(temp, path)
}
function name(platform, item) {
  return (
    'DuckyTwister-' +
    item.track +
    '-' +
    item.version +
    '.' +
    item.build +
    (platform === 'windows' ? '.exe' : '.apk')
  )
}
function validate(rows, track, build) {
  requireThat(
    plain(rows) && branches.includes(track) && Number.isSafeInteger(build) && build > 0 && build <= 65535,
  )
  for (const platform of platforms) {
    const r = rows[platform]
    requireThat(
      plain(r) &&
        typeof r.version === 'string' &&
        /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(r.version) &&
        r.version.split('.').every((n) => +n <= 65535) &&
        r.track === track &&
        r.build === build &&
        Number.isSafeInteger(r.size) &&
        r.size > 0 &&
        r.size <= 256 * 1024 * 1024 &&
        typeof r.sha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(r.sha256) &&
        Array.isArray(r.notes) &&
        r.notes.length > 0 &&
        r.notes.length <= 20 &&
        r.notes.every(
          (line) =>
            typeof line === 'string' &&
            line.trim() &&
            line.length <= 220 &&
            !/[\p{Cc}\p{Bidi_Control}]/u.test(line),
        ),
    )
  }
  requireThat(rows.windows.version === rows.android.version)
}
async function main() {
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      bundle: { type: 'string' },
      sha256: { type: 'string' },
      track: { type: 'string' },
      build: { type: 'string' },
      approve: { type: 'string' },
      'legacy-beta': { type: 'boolean' },
      'legacy-stable': { type: 'boolean' },
    },
  })
  const cmd = positionals[0]
  requireThat(
    positionals.length === 1 &&
      ['init', 'inspect', 'receive', 'activate', 'rollback', 'withdraw'].includes(cmd),
    '使用 init / inspect / receive / activate / rollback / withdraw',
  )
  requireThat(v.root && isAbsolute(v.root), '必须指定独立目录的绝对路径')
  const root = resolve(v.root)
  if (cmd === 'init') await mkdir(root, { recursive: true })
  const base = fileURLToPath(new URL('..', import.meta.url))
  const rel = relative(base, await realpath(root))
  requireThat(
    (rel.startsWith('..' + sep) ||
      isAbsolute(rel) ||
      (rel === 'updates' &&
        !(await exists(join(base, 'vite.config.ts'))) &&
        !(await exists(join(base, '.git'))))) &&
      (await lstat(root)).isDirectory(),
    '更新目录应独立于源码，且不能是软链接',
  )
  const latest = join(root, 'latest.json')
  if (cmd === 'init') {
    requireThat((await readdir(root)).length === 0, '拒绝接管非空目录')
    await writeFile(
      latest,
      JSON.stringify({ schema: 2, legacyTrack: 'stable', tracks: {}, revoked: [] }) + '\n',
      { flag: 'wx' },
    )
    return console.log('已初始化空更新目录')
  }
  const lock = join(root, '.release.lock')
  if (cmd !== 'inspect') await writeFile(lock, String(process.pid), { flag: 'wx' })
  try {
    const index = await json(latest)
    requireThat(
      index.schema === 2 &&
        plain(index.tracks) &&
        Array.isArray(index.revoked) &&
        ['stable', 'beta'].includes(index.legacyTrack),
      '无法管理旧版或无效清单，请先初始化独立新目录',
    )
    for (const [branch, rows] of Object.entries(index.tracks)) {
      validate(rows, branch, rows?.windows?.build)
      requireThat(!index.revoked.includes(branch + '-' + rows.windows.build), '正在分发已撤销的版本')
      if (cmd === 'inspect') for (const p of platforms) await verify(join(root, name(p, rows[p])), rows[p])
    }
    if (cmd === 'inspect') {
      console.log(
        JSON.stringify(
          {
            legacyTrack: index.legacyTrack,
            active: Object.entries(index.tracks).map(([track, r]) => ({
              track,
              version: r.windows.version,
              build: r.windows.build,
            })),
            revoked: index.revoked,
            history: (await readdir(root)).filter((n) => /^history-(stable|beta|dev)-\d+\.json$/.test(n)),
          },
          null,
          2,
        ),
      )
      return
    }
    const track = v.track,
      build = Number(v.build)
    requireThat(
      branches.includes(track) &&
        String(build) === v.build &&
        Number.isSafeInteger(build) &&
        build > 0 &&
        build <= 65535,
      '需要 --track 与 --build',
    )
    const id = track + '-' + build
    const history = join(root, 'history-' + id + '.json')
    const approved = (index.approved ??= [])
    requireThat(Array.isArray(approved))
    const active = index.tracks[track]?.windows.build
    requireThat(!index.revoked.includes(id), '该构建已撤销，不得再次分发')
    if (cmd === 'receive') {
      requireThat(
        v.bundle && isAbsolute(v.bundle) && /^[a-f0-9]{64}$/i.test(v.sha256 || ''),
        '需要独立包目录和构建端输出的 SHA-256',
      )
      requireThat(
        (await lstat(v.bundle)).isDirectory() && !(await exists(history)),
        '已收到此构建或输入目录无效',
      )
      const bundle = await json(join(v.bundle, 'bundle.json'), v.sha256)
      requireThat(bundle.schema === 2 && bundle.track === track && bundle.build === build)
      validate(bundle.packages, track, build)
      const previous = await readdir(root)
      requireThat(
        !previous.some(
          (n) =>
            /^history-(stable|beta|dev)-\d+\.json$/.test(n) &&
            Number(n.split('-').pop().split('.')[0]) >= build,
        ),
        '构建编号必须在所有渠道全局递增',
      )
      for (const platform of platforms) {
        const r = bundle.packages[platform]
        const filename = name(platform, r),
          target = join(root, filename)
        if (!(await exists(target))) {
          const source = join(v.bundle, filename)
          await file(source, r.size)
          const temp = target + '.' + randomUUID() + '.partial'
          await copyFile(source, temp, constants.COPYFILE_EXCL)
          await verify(temp, r)
          await rename(temp, target)
        } else await verify(target, r)
      }
      await atomic(history, bundle)
      return console.log('已接收并校验 ' + id + '。未切换 latest.json。')
    }
    requireThat(v.approve === cmd + ':' + id, '缺少与操作和构建匹配的显式批准参数')
    requireThat(!(v['legacy-beta'] && v['legacy-stable']))
    if (cmd === 'withdraw') {
      requireThat(await exists(history), '找不到目标构建')
      index.revoked.push(id)
      if (active === build) delete index.tracks[track]
    } else {
      const bundle = await json(history)
      validate(bundle.packages, track, build)
      if (cmd === 'rollback')
        requireThat(approved.includes(id) && (!active || build < active), '只可回退到已批准的较早版本')
      else {
        const all = approved.filter((key) => key.startsWith(track + '-'))
        requireThat(
          all.every((key) => Number(key.slice(track.length + 1)) < build),
          '禁止复用构建号或隐式降级',
        )
      }
      const rows = { rollout: 100 }
      const publishedAt = new Date().toISOString()
      for (const platform of platforms) {
        const r = bundle.packages[platform]
        await verify(join(root, name(platform, r)), r)
        rows[platform] = {
          version: r.version,
          build,
          track,
          size: r.size,
          sha256: r.sha256,
          notes: r.notes,
          publishedAt,
        }
      }
      index.tracks[track] = rows
      if (cmd === 'activate') approved.push(id)
    }
    if (v['legacy-beta']) index.legacyTrack = 'beta'
    if (v['legacy-stable']) index.legacyTrack = 'stable'
    await atomic(latest, index)
    console.log(cmd + ' ' + id + ' 已原子切换。')
  } finally {
    if (cmd !== 'inspect') await unlink(lock)
  }
}
main().catch((error) => {
  console.error(error.code || error.message)
  process.exitCode = 1
})
