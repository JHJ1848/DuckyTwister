import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))

// Never send synthetic identities, UI test data, or local passwords to the
// production service when a candidate happens to occupy dist/.
export function previewWeb(explicit) {
  const folders = explicit ? [explicit] : ['local-web', 'output/local-web', 'dist']
  for (const folder of folders) {
    const dir = resolve(root, folder)
    try {
      const info = JSON.parse(readFileSync(resolve(dir, 'build.json'), 'utf8'))
      if (info.channel === 'preview' && info.origin === '') return dir
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  throw new Error('找不到独立本机网页包，请先运行 npm run build:local')
}
