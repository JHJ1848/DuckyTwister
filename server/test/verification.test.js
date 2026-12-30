import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDuckyTwister } from '../app.js'
import { verification } from '../verification.js'

const address = 'qa+plaza@example.org'
const requestCode = '/registration/email-code'
const wrong = code => code === '000000' ? '123456' : '000000'
async function setup(t, settings = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ducky-verify-'))
  const mailbox = []
  const app = createDuckyTwister({ dataDir, mailer: {send: async msg => { mailbox.push(msg) }}, ...settings })
  t.after(async () => {
    await app.close()
    await rm(dataDir,{recursive:true,force:true})
  })
  const url = await app.listen(0)
  async function post(path, data) {
    const res = await fetch(url+'/api'+path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) })
    assert.equal(res.headers.get('cache-control'),'no-store')
    return {status:res.status,body:await res.json(),retry:res.headers.get('retry-after')}
  }
  return {mailbox,post,app,url}
}

test('邮件接口不允许自定义收件列表、主题、正文、换行或缺失口令', async t => {
  const invite=randomUUID()
  const {mailbox, post} = await setup(t,{ invite })
  assert.equal((await post(requestCode,{email:address})).status,403)
  for(const patch of [{email:address+'\r\nBcc:other@example.org'},{email:[address]},{email:'a..a@example.org'},
    {email:'a@b'},{email:address+',second@example.org'},{subject:'test'},{html:'test'},{text:'test'},{from:address}]) {
    assert.equal((await post(requestCode,{email:address,invite,...patch})).status,400)
  }
  assert.equal(mailbox.length,0)
  assert.equal((await post(requestCode,{email:address,invite})).status,202)
  assert.equal(mailbox.length,1)
})

test('注册强制校验邮箱、六位验证码，两个并发请求只创建一个账号，支持邮箱登录', async t => {
  const {mailbox,post,app,url} = await setup(t)
  const credentials={consent:(await (await fetch(url+'/api/privacy/policy')).json()).consent,name:'小松鼠',password:randomUUID(),avatar:35,gender:'private'}
  assert.equal((await post('/register',credentials)).status,400)
  assert.equal((await post('/register',{...credentials,consent:undefined})).status,422)
  assert.equal((await post('/register',{...credentials,consent:{...credentials.consent,service:'old'}})).status,409)
  const replies=await Promise.all([post(requestCode,{email:address.toUpperCase()}),post(requestCode,{email:address})])
  assert.deepEqual(replies.map(x=>x.status).sort(),[202,429])
  assert.deepEqual(replies.find(r=>r.status===202).body,{ok:true,retryAfter:60,expiresIn:300,delivery:'local'})
  assert.ok(Number(replies.find(r=>r.status===429).retry)>0)
  assert.equal(mailbox.length,1)
  const {email,code}=mailbox[0]
  assert.equal(email,address)
  assert.match(code,/^\d{6}$/)
  assert.equal((await post('/register',{...credentials, email, code:wrong(code)})).status,400)
  assert.equal((await post('/register',{...credentials, email:'else@example.org',code})).status,400)
  assert.equal((await post('/register',{...credentials, name:address, email,code})).status,400)
  for (const patch of [{avatar:undefined},{avatar:-1},{avatar:36},{gender:undefined},{gender:null},{gender:'unknown'}]) {
    assert.equal((await post('/register',{...credentials,email,code,...patch})).status,400)
  }
  const results=await Promise.all(['小松鼠','小松鼠二号'].map(name=>post('/register',{...credentials,name,email,code})))
  assert.equal(results.filter(r=>r.status===200).length,1)
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM verified_emails').get().n,1)
  assert.notEqual(app.db.prepare('SELECT email_hash FROM verified_emails').get().email_hash,email)
  assert.equal((await post('/register',{...credentials,name:'已用验证码',email,code})).status,400)
  const login=await post('/login',{name:email.toUpperCase(),password:credentials.password})
  assert.equal(login.status,200)
  assert.deepEqual(Object.keys(login.body.user).sort(),['avatar','avatarVersion','gender','id','moderator','mutedUntil','name','needsEmail'])
  const rooms=await (await fetch(url+'/api/rooms',{headers:{Authorization:'Bearer '+login.body.token}})).json()
  assert.equal(rooms.rooms[0].isPlaza,true)
  assert.equal(JSON.stringify(rooms).includes(address),false)
})

test('重发使旧挑战失效，五次错误后锁定，五分钟过期，按邮箱限制小时配额', async t=>{
  let now=0
  const deliveries=[]
  const codes=verification({send:async m=>deliveries.push(m)},()=>now)
  t.after(()=>codes.close())
  await codes.issue(address,'local')
  const first=codes.validate(address,deliveries[0].code)
  now+=60_000
  await codes.issue(address,'local')
  assert.throws(first,{code:'CODE_INVALID'})
  for(let i=0;i<5;i++)assert.throws(()=>codes.validate(address,wrong(deliveries[1].code)),{code:'CODE_INVALID'})
  assert.throws(()=>codes.validate(address,deliveries[1].code),{code:'CODE_INVALID'})
  now+=60_000
  await codes.issue(address,'local')
  now+=300_000
  assert.throws(()=>codes.validate(address,deliveries[2].code),{code:'CODE_INVALID'})
  for(let i=0;i<2;i++){await codes.issue(address,'local');now+=60_000}
  await assert.rejects(codes.issue(address,'other'),{status:429})
})

test('发信失败、禁用、关闭注册均拒绝，响应不披露供应商异常', async t=>{
  const failure=await setup(t,{mailer:{send:async()=>{throw Error('private SMTP reply')}}})
  const reply=await failure.post(requestCode,{email:address})
  assert.equal(reply.status,503)
  assert.equal(JSON.stringify(reply).includes('private SMTP'),false)
  const disabled=await setup(t,{mailer:null})
  assert.equal((await disabled.post(requestCode,{email:address})).status,503)
  const closed=await setup(t,{registration:'closed'})
  assert.equal((await closed.post(requestCode,{email:address})).status,403)
  assert.equal(closed.mailbox.length,0)
  assert.throws(()=>createDuckyTwister({host:'0.0.0.0',mail:{mode:'local'}}),/回环/)
})

test('验证码按用途、绑定账号及密码版本隔离，找回码失败和失效均不能消费', async t => {
  let time = 100
  const inbox = []
  const codes = verification({ send: async data => { inbox.push(data) } }, () => time)
  t.after(() => codes.close())
  await codes.issue(address, 'test')
  const signup = inbox.at(-1)
  assert.equal(signup.purpose, 'register')
  assert.throws(() => codes.validate(address, signup.code, 'bind', 1), { code: 'CODE_INVALID' })
  assert.throws(() => codes.validate(address, signup.code, 'reset', '1:v1'), { code: 'CODE_INVALID' })
  await codes.issue(address, 'test', 'bind', 1)
  const binding = inbox.at(-1)
  assert.equal(binding.purpose, 'bind')
  assert.throws(() => codes.validate(address, binding.code, 'bind', 2), { code: 'CODE_INVALID' })
  assert.throws(() => codes.validate(address, binding.code, 'reset', '1:v1'), { code: 'CODE_INVALID' })
  codes.validate(address, binding.code, 'bind', 1)()
  await codes.issue(address, 'test', 'reset', '1:v1')
  await new Promise(resolve => setImmediate(resolve))
  const reset = inbox.at(-1)
  assert.equal(reset.purpose, 'reset')
  assert.throws(() => codes.validate(address, reset.code, 'reset', '1:v2'), { code: 'CODE_INVALID' })
  const consume = codes.validate(address, reset.code, 'reset', '1:v1')
  time += 300_000
  assert.throws(consume, { code: 'CODE_INVALID' })
  assert.throws(() => codes.validate(address, reset.code, 'reset', '1:v1'), { code: 'CODE_INVALID' })
})

test('找回密码拒绝非法输入，邮箱不存在与投递失败的响应和冷却一致，失败码无效', async t => {
  const outbox = []
  const { post, url } = await setup(t, { mailer: { send: async data => {
    outbox.push(data)
    if (data.purpose === 'reset') throw Error('private SMTP reply')
  } } })
  const path = '/password/email-code'
  await post(requestCode, { email: address })
  const account = { consent:(await (await fetch(url+'/api/privacy/policy')).json()).consent, name: '早春', password: randomUUID(), avatar: 0, gender: 'private', email: address }
  assert.equal((await post('/register', { ...account, code: outbox[0].code })).status, 200)
  assert.equal((await post(path, { email: address, subject: 'not allowed' })).status, 400)
  const unknown = 'nobody@example.org'
  const failed = await post(path, { email: address })
  assert.equal(failed.status, 202)
  assert.deepEqual(await post(path, { email: unknown }), failed)
  assert.equal(outbox.length, 2)
  for (const email of [address, unknown]) {
    assert.equal((await post(path, { email })).status, 429)
    const reset = await post('/password/reset', { email, code: outbox[1].code, password: randomUUID() })
    assert.equal(reset.status, 400)
    assert.equal(reset.body.code, 'CODE_INVALID')
  }
  assert.equal((await post('/login', { name: address, password: account.password })).status, 200)
  const disabled = await setup(t, { mailer: null })
  assert.equal((await disabled.post(path, { email: address })).status, 503)
})
