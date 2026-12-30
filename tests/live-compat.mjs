// Isolated end-to-end check. No real email, downloads or device installations.
import { chromium } from 'playwright'
import { createHash,randomUUID } from 'node:crypto'
import { mkdtemp,readFile,rename,rm,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import {createDuckyTwister} from '../server/app.js'
import {previewWeb} from '../ops/preview.mjs'
const dir=await mkdtemp(join(tmpdir(),'ducky-compat-ui-'))
const {version,build,track}=JSON.parse(await readFile('release.json','utf8'))
let code
const service=createDuckyTwister({webDir:previewWeb('output/local-web'),dataDir:join(dir,'db'),updatesDir:dir,mailer:{send:async m=>{code=m.code}}})
const url=await service.listen(0)
const browser=await chromium.launch()
const page=await browser.newPage({locale:'zh-CN',viewport:{width:980,height:720}})
const errors=[]
page.setDefaultTimeout(6000)
page.on('pageerror',e=>errors.push(e.message))
try{
 const call=async(path,body)=>(await fetch(url+'/api/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}})).json()
 const email='local@example.org'
 await call('registration/email-code',{email})
 const {consent}=await call('privacy/policy')
 const {user,token}=await call('register',{email,code,consent,name:'北岸',gender:'private',avatar:1,password:randomUUID()})
 const roomId=service.db.prepare('SELECT id FROM rooms WHERE owner_id=0').get().id
 const session={user,token,base:url}
 const staged=Buffer.from('offline-test-only')
 const target={track,version,build:build+1,size:staged.length,sha256:createHash('sha256').update(staged).digest('hex'),publishedAt:new Date().toISOString(),notes:['隔离升级测试']}
 await writeFile(join(dir,'DuckyTwister-'+track+'-'+version+'.'+target.build+'.exe'),staged)
 await writeFile(join(dir,'latest.json'),JSON.stringify({schema:2,tracks:{[track]:{windows:target}},revoked:[]}))
 const policy=async enabled=>{
 const rules=enabled?[{platform:'windows',arch:'x64',track,minBuild:build+1,target:{build:target.build,protocol:5,sha256:target.sha256}}]:[]
 await writeFile(join(dir,'stage'),JSON.stringify({schema:1,missing:'block',rules}))
 await rename(join(dir,'stage'),join(dir,'compatibility.json'))
 }
 await policy(false)
 const messageId=randomUUID()
 await page.addInitScript(({session,messageId,roomId})=>{
   localStorage.setItem('ducky:skip-guide','1')
   if(localStorage.getItem('seeded'))return
   localStorage.setItem('seeded','yes')
   localStorage.setItem('duckytwister:session',JSON.stringify(session))
   localStorage.setItem('duckytwister:'+session.base+':'+session.user.id+'outbox:'+roomId,JSON.stringify([{clientId:messageId,text:'只允许送达一次',at:Date.now(),resumeAfterUpgrade:true}]))
 },{session,messageId,roomId})
 // Older plaza payloads had no floor. Upgrading the service while the
 // composer stays mounted must not revoke the queue or discard drafts.
 let legacyPlaza=true
 await page.route('**/api/rooms*',async route=>{
   if(new URL(route.request().url()).pathname!='/api/rooms'||!legacyPlaza)return route.continue()
   const response=await route.fetch()
   const json=await response.json()
   for(const room of json.rooms)if(room.isPlaza)delete room.floor
   await route.fulfill({response,json})
 })
 let sockets=0,ready=0,business=0
 page.on('websocket',ws=>{sockets++;ws.on('framereceived',frame=>{if(JSON.parse(frame.payload).type==='ready')ready++})})
 page.on('request',r=>{if(/\/api\/(?!health|compatibility|updates)/.test(r.url()))business++})
 await page.goto(url+'/?native=windows')
 const input=page.getByRole('textbox',{name:'消息内容'})
 await input.waitFor()
 await page.locator('.bubble').filter({hasText:'只允许送达一次'}).first().waitFor()
 await input.fill('升级要保留的草稿')
 await policy(true)
 const gate=page.getByRole('dialog',{name:'需要更新'})
 await gate.waitFor()
 await page.keyboard.press('Escape')
 assert(await gate.isVisible())
 const first=business
 await page.waitForTimeout(2700)
 assert.equal(business,first)
 assert.equal(sockets,1)
 await page.reload()
 await gate.waitFor()
 assert.equal(sockets,1)
 assert.equal(business,first)
 await policy(false)
 await gate.getByRole('button',{name:'检查更新'}).click()
 await input.waitFor()
 assert.equal(await input.inputValue(),'升级要保留的草稿')
 await page.waitForTimeout(500)
 assert.equal(ready,2)
 assert.equal(sockets,2)
 assert.equal(service.db.prepare('SELECT count(*) AS n FROM messages WHERE client_id=?').get(messageId).n,1)
 legacyPlaza=false
 const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/rooms' && r.ok())
 await page.context().setOffline(true)
 await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
 await page.waitForTimeout(450)
 await page.context().setOffline(false)
 await page.evaluate(()=>window.dispatchEvent(new Event('online')))
 await refreshed
 await page.locator('.shell[data-connection=up]').waitFor()
 await page.waitForTimeout(300)
 assert.equal(await input.inputValue(),'升级要保留的草稿')
 await page.locator('.compose-row > .send').click()
 const bubble=page.locator('.messages .bubble').filter({hasText:'升级要保留的草稿'})
 await bubble.first().waitFor()
 await page.waitForTimeout(300)
 assert.equal(await bubble.count(),1)
 assert.equal(service.db.prepare('SELECT count(*) AS n FROM messages WHERE text=?').get('升级要保留的草稿').n,1)
 console.log('PASS legacy plaza reconnect keeps draft, sends one message')
 let rejectUpload=true
 await page.route('**/api/rooms/*/messages',route=>{
  if(rejectUpload && route.request().method()==='POST')return route.abort('failed')
  return route.continue()
 })
 await page.locator('input[aria-label="选择文件"]').setInputFiles({name:'ducky-outbox-recovery.txt',mimeType:'text/plain',buffer:Buffer.from('isolated-document')})
 await input.fill('文件重启重试')
 await page.locator('.compose-row > .send').click()
 await page.locator('.outgoing .post-error').waitFor()
 const readQueue=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)), 'duckytwister:'+session.base+':'+session.user.id+'outbox:'+roomId)
 const [queued]=await readQueue()
 assert.equal(queued.media,true)
 assert(!JSON.stringify(queued).includes('ducky-outbox-recovery.txt'))
 await page.reload()
 await input.waitFor()
 await page.locator('.outgoing .bubble').filter({hasText:'ducky-outbox-recovery.txt'}).waitFor()
 assert.equal((await readQueue())[0].clientId,queued.clientId)
 rejectUpload=false
 await page.getByRole('button',{name:'重新发送'}).click()
 await page.locator('.outgoing').waitFor({state:'detached'})
 assert.equal(service.db.prepare('SELECT count(*) AS n FROM messages WHERE client_id=?').get(queued.clientId).n,1)
 assert.deepEqual(await readQueue(),null)
 console.log('PASS isolated browser file send failed, survived reload, retried with original id, exactly one DB message')
 assert.deepEqual(errors,[])
 console.log('PASS live gate, 2.7 s blocked and reload: no business requests or new sockets; rollback: 1 new ready; draft and idempotent message count=1')
}catch(e){console.error((await page.locator('body').innerText()).slice(-230),errors);throw e}finally{await browser.close();await service.close();await rm(dir,{recursive:true,force:true})}
