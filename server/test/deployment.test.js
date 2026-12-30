import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDuckyTwister } from '../app.js'
import { validateDeployment, validateWebBuild, runtimeConfig, releaseOrigin, mailConfig } from '../config.js'

const temp = async t => {
  const root = await mkdtemp(join(tmpdir(), 'ducky-deploy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('部署模式和公开域名检查拒绝调试投递、错误代理、地址注入与未配置注册开关', () => {
  const env = { NODE_ENV: 'production', REGISTRATION: 'open', TRUST_PROXY: '1', PUBLIC_ORIGIN: 'https://github.com', PUBLIC_PATH: '/ducky' }
  const smtp = { mode: 'smtp' }
  assert.equal(validateDeployment(env, smtp).mode, 'production')
  for (const opt of [{ TRUST_PROXY: '0' }, { PUBLIC_PATH: '/anything' }, { REGISTRATION: '' }, { DEPLOYMENT_MODE: 'other' }])
    assert.throws(() => validateDeployment({ ...env, ...opt }, smtp))
  for (const raw of ['', 'https://127.0.0.1', 'https://localhost', 'http://localhost', 'https://chat.example.org',
    env.PUBLIC_ORIGIN + '/admin', env.PUBLIC_ORIGIN + '?x=1', env.PUBLIC_ORIGIN + '#x']) {
    assert.throws(() => releaseOrigin(raw), /PUBLIC_ORIGIN/)
  }
  for (const mode of ['disabled', 'local']) assert.throws(() => validateDeployment(env, {mode}))
  const locked = { ...env, REGISTRATION: 'closed', ALLOW_LOGIN_ONLY: '1' }
  assert.equal(validateDeployment(locked, {mode: 'disabled'}).mode, 'production')
  assert.throws(() => validateDeployment(locked, {mode:'local'}))
  assert.throws(() => validateDeployment({DEPLOYMENT_MODE: 'test'}, smtp))
  assert.throws(() => validateDeployment({HOST:'0.0.0.0'}, {mode:'disabled'}))
})

test('生产同源网页可迁移，拒绝预览、版本不符和固定入口错配', () => {
  const version = '0.4.0'
  const site = { version, channel: 'server', origin: '' }
  const endpoint = 'https://chat.example.org/ducky'
  validateWebBuild(site, version, endpoint)
  validateWebBuild(site, version, 'https://example.org')
  for (const change of [{ channel: 'preview' }, { version: '0.3.0' }, { origin: endpoint }, { origin: undefined }])
    assert.throws(() => validateWebBuild({ ...site, ...change }, version, endpoint), /渠道/)
  for (const channel of ['candidate', 'release']) {
    const pinned = { version, channel, origin: endpoint }
    validateWebBuild(pinned, version, endpoint)
    assert.throws(() => validateWebBuild(pinned, version, 'https://chat.example.org'), /渠道/)
    assert.throws(() => validateWebBuild({ ...pinned, origin: '' }, version, endpoint), /渠道/)
  }
})

test('生产服务隔离本机变量，管理员只接受明确编号，读凭据文件失败时禁止降级', async t => {
  const root = await temp(t)
  const config = join(root, 'server.env')
  await writeFile(config, 'MODERATOR_IDS=2,3,2\nREGISTRATION=open\n')
  assert.deepEqual(runtimeConfig(config, {}).moderatorIds, [2, 3])
  assert.equal(runtimeConfig(config, {NODE_ENV:'production'}).moderatorIds, undefined)
  for (const raw of ['1,', '0', '2.5', '-4', '1,,2', '9007199254740992'])
    assert.throws(() => runtimeConfig(config, {MODERATOR_IDS:raw}), /MODERATOR_IDS/)
  const system = { CREDENTIALS_DIRECTORY: root, MAIL_MODE: 'local' }
  assert.throws(() => mailConfig(system), /专用发信配置/)
  await writeFile(join(root, 'mail.env'), 'MAIL_MODE=smtp\nSMTP_PORT=465\n')
  assert.equal(mailConfig(system).mode, 'smtp')
})

test('就绪接口只返回布尔值，更新包按固定文件名读取并在发生修改时拒绝下载', async t => {
  const root = await temp(t)
  const updatesDir = join(root, 'published')
  await mkdir(updatesDir)
  const sample = Buffer.from(randomUUID())
  const android = {version:'0.4.1',size:sample.length,sha256:createHash('sha256').update(sample).digest('hex')}
  const file = join(updatesDir, 'DuckyTwister-0.4.1.apk')
  const manifest = join(updatesDir, 'latest.json')
  await writeFile(file, sample)
  await writeFile(manifest, JSON.stringify({android}))
  const app = createDuckyTwister({dataDir:join(root,'db'), updatesDir})
  const url = await app.listen(0)
  try {
    const call = path => fetch(url + '/api/' + path)
    assert.deepEqual(await (await call('ready')).json(), {ok:true})
    assert.deepEqual(await (await call('updates/windows')).json(), {update:null})
    assert.deepEqual(await (await call('updates/android')).json(), {update:android})
    const download = await call('updates/android/0.4.1.apk')
    assert.match(download.headers.get('content-disposition'), /attachment/)
    assert.deepEqual(Buffer.from(await download.arrayBuffer()),sample)
    assert.equal((await call('updates/android/0.4.1.exe')).status,404)
    await writeFile(file, Buffer.alloc(0))
    assert.equal((await call('updates/android/0.4.1.apk')).status,503)
    const status = app.metrics()
    assert.equal(status.ok,true)
    assert.equal(status.online,0)
    assert.equal(status.failed,1)
    assert(!Object.keys(status).some(key=>/mail|name|token|pass|path|dataDir|address/i.test(key)))
  } finally { await app.close() }
  assert.throws(() => createDuckyTwister({dataDir: join(root,'db'),updatesDir}), /完整性/)
})
