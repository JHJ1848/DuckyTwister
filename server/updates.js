import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { HttpError } from './input.js'

// An administrator provisions a separate, read-only release directory. Never
// serve arbitrary files, follow a redirect, or take a download URL from JSON.
export function publishedUpdates(directory) {
  const releases = new Map()
  if (!directory) return releases
  const invalid = () => { throw Error('更新清单或安装包未通过完整性检查') }
  try {
    if (!isAbsolute(directory) || !lstatSync(directory).isDirectory()) invalid()
    const manifest = join(directory, 'latest.json')
    const info = lstatSync(manifest)
    if (!info.isFile() || info.size > 8192) invalid()
    const data = JSON.parse(readFileSync(manifest, 'utf8'))
    for (const platform of ['windows', 'android']) {
      const item = data[platform]
      if (!item) continue
      const { version, sha256, size } = item
      if (!/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version) ||
          !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size < 1) invalid()
      const name = version + (platform === 'android' ? '.apk' : '.exe')
      const file = join(directory, 'DuckyTwister-' + name)
      if (!lstatSync(file).isFile()) invalid()
      const fd = openSync(file, 'r')
      let verified
      try {
        verified = fstatSync(fd)
        if (verified.size !== size) invalid()
        const hash = createHash('sha256')
        const buffer = Buffer.allocUnsafe(128 * 1024)
        let length
        while ((length = readSync(fd, buffer))) hash.update(buffer.subarray(0, length))
        if (hash.digest('hex') !== sha256) invalid()
      } finally {
        closeSync(fd)
      }
      releases.set(platform, {
        name, metadata: {version, sha256, size},
        async stream(response) {
          const fileHandle = await open(file, 'r')
          try {
            const current = await fileHandle.stat()
            if (['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => current[key] !== verified[key]))
              throw new HttpError(503, 'UPDATE_CHANGED', '版本正在更新，请稍后重试')
            response.setHeader('Content-Type', 'application/octet-stream')
            response.setHeader('Content-Disposition', 'attachment; filename="DuckyTwister-' + name + '"')
            response.setHeader('Content-Length', size)
            await pipeline(fileHandle.createReadStream({autoClose: false}), response)
          } finally {
            await fileHandle.close()
          }
        },
      })
    }
    return releases
  } catch { return invalid() }
}
