import { defineConfig } from 'vite'
import { uiLabels } from './web/i18n-plugin'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { releaseOrigin } from './server/config.js'

const { version, build, track, notes } = JSON.parse(
  readFileSync(new URL('./release.json', import.meta.url), 'utf8'),
)
if (
  version !== JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ||
  !Number.isInteger(build) ||
  build < 1 ||
  build > 65535 ||
  !['stable', 'beta', 'dev'].includes(track) ||
  !/^([0-9]{1,5}\.){2}[0-9]{1,5}$/.test(version) ||
  version.split('.').some((v: string) => Number(v) > 65535 || String(Number(v)) !== v) ||
  !Array.isArray(notes) ||
  !notes.length ||
  notes.length > 20 ||
  notes.some((line) => typeof line !== 'string' || !line.trim() || line.length > 220)
)
  throw Error('请检查 release.json 中的版本、构建号、分发渠道和更新日志')
export default defineConfig(({ mode }) => {
  const channel = ['candidate', 'release', 'server'].includes(mode) ? mode : 'preview'
  let origin = ''
  if (channel === 'candidate' || channel === 'release') {
    // Pick only the two public client fields. Never expose dotenv contents via Vite.
    const config = process.env.PUBLIC_ORIGIN
      ? process.env
      : parseEnv(readFileSync(new URL('./private/cloud.env', import.meta.url), 'utf8'))
    if (config.PUBLIC_PATH && config.PUBLIC_PATH !== '/ducky') throw Error('PUBLIC_PATH 仅支持 /ducky 或留空')
    origin = releaseOrigin(config.PUBLIC_ORIGIN) + (config.PUBLIC_PATH || '')
  }
  return {
    base: './',
    envDir: false,
    envPrefix: '__DUCKY_UNUSED__',
    define: {
      __DUCKY_FEED_KEY__: JSON.stringify(
        origin
          ? JSON.parse(readFileSync(new URL('./public/update-public.json', import.meta.url), 'utf8')).spki
          : '',
      ),
      __DUCKY_ORIGIN__: JSON.stringify(origin),
      __DUCKY_SERVER_WEB__: channel === 'server',
      __DUCKY_VERSION__: JSON.stringify(version),
      __DUCKY_BUILD__: JSON.stringify(build),
      __DUCKY_TRACK__: JSON.stringify(track),
    },
    plugins: [
      uiLabels(),
      react(),
      {
        name: 'duckytwister-channel',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'build.json',
            source: JSON.stringify({ version, channel, origin, build, track }),
          })
        },
      },
    ],
    server: {
      fs: {
        deny: [
          '.env',
          '.env.*',
          '*.env',
          '*.{crt,pem,p12,pfx,key,jks,keystore,mobileprovision}',
          '**/.git/**',
          '**/private/**',
          '**/.signing/**',
          '**/server/data/**',
          '**/*.sqlite*',
          '**/artifacts/**',
          '**/output/**',
        ],
      },
      proxy: {
        '/api': { target: 'http://127.0.0.1:47831' },
        '/ws': { target: 'ws://127.0.0.1:47831', ws: true },
      },
    },
    build: { target: ['es2020', 'safari16', 'chrome100'], modulePreload: false, sourcemap: false },
  }
})
