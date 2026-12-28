import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const out = resolve('artifacts/review')
await mkdir(out, { recursive: true })
const index = await readFile('dist/index.html', 'utf8')
const css = await readFile(join('dist', index.match(/href="(\.\/assets\/[^"]+\.css)"/)[1]), 'utf8')
const script = await readFile(join('dist', index.match(/src="(\.\/assets\/[^"]+\.js)"/)[1]), 'utf8')
const images = {}
for (const file of await readdir('dist/art')) {
  if (!/\.(webp|svg)$/.test(file)) continue
  const type = file.endsWith('.svg') ? 'svg+xml' : 'webp'
  images[file] = `data:image/${type};base64,` + (await readFile(join('dist/art', file))).toString('base64')
}
const app = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<style>${css}</style></head><body><div id="root"></div>
<script>window.duckytwisterPreviewArt=${JSON.stringify(images)}</script>
<script type="module">${script.replaceAll('</script', '<\\/script')}</script></body></html>`
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; frame-src 'self' about:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<link rel="icon" href="${images['duckytwister.svg']}">
<title>Ducky Twister · 样式预览</title>
<style>
*{box-sizing:border-box}body{--bg:#0d0f12;--bar:#15171b;--ink:#f2f4f5;--sub:#a5a9b1;--line:#2b2e34;--item:#2d3036;--key:#78e7bf;background:var(--bg);color:var(--ink);margin:0;height:100dvh;min-height:200px;display:flex;flex-direction:column;font:14px/1.4 "Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
body.light{--bg:#e8ebed;--bar:#fff;--ink:#151a20;--sub:#5e6671;--line:#dce1e4;--item:#e9eeef;--key:#157f62}
header,button,nav,.word{display:flex;align-items:center}header{justify-content:space-between;flex-shrink:0;gap:10px;padding:0 24px;background:var(--bar);height:64px;border-bottom:1px solid var(--line)}
.word{gap:10px;font-size:17px}.word img{width:32px;height:32px}.word span{font-size:12px;margin-left:4px;border-left:1px solid var(--line);padding-left:14px;color:var(--sub)}
nav{gap:4px}button{height:38px;gap:8px;padding-inline:14px;border:0;color:var(--sub);font:inherit;cursor:pointer;background:transparent;border-radius:11px}
button[aria-pressed="true"],button:hover{color:var(--ink);background:var(--item)}
button:focus-visible{outline:2px solid var(--key)}button svg{width:18px;height:18px;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.7;fill:none}
#theme{margin-left:8px;padding-inline:10px}.stage{flex:1;min-height:0;position:relative;margin:18px 22px}
#frame{position:absolute;top:50%;left:50%;transform-origin:50% 50%;background:var(--bar);border-radius:18px;box-shadow:0 18px 65px #0002,0 0 0 1px var(--line);overflow:hidden}
.phone #frame{border-radius:34px;box-shadow:0 16px 70px #0004,0 0 0 5px var(--item),0 0 0 6px var(--line)}
iframe{width:100%;height:100%;border:0;display:block}
@media(max-width:690px){header{height:53px;padding:0 12px}.word span,button span{display:none}button{padding-inline:9px;min-width:38px;justify-content:center}.word{font-size:15px}.word img{width:27px;height:27px}.stage{margin:0}.phone #frame{border-radius:0;box-shadow:none}}
</style></head><body>
<header><div class="word"><img alt="" src="${images['duckytwister.svg']}"><b>Ducky Twister</b><span>太鸟转转转聊天室</span></div>
<nav aria-label="选择预览设备">
<button id="desktop" aria-label="桌面" title="桌面"><svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2.5"/><path d="M12 17v4m-5 0h10"/></svg><span>桌面</span></button>
<button id="phone" aria-label="手机" title="手机"><svg viewBox="0 0 24 24"><rect x="5" y="1.7" width="14" height="20.6" rx="3"/><path d="M11 19h2"/></svg><span>手机</span></button>
<button id="theme" aria-label="切换深浅色" title="切换深浅色"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18Z"/></svg><span>浅色</span></button>
</nav></header>
<div class="stage"><div id="frame"><iframe title="Ducky Twister聊天室" sandbox="allow-scripts allow-forms allow-modals"></iframe></div></div>
<script>
const stage=document.querySelector('.stage'),frame=document.querySelector('#frame'),app=document.querySelector('iframe')
const phone=document.querySelector('#phone'),desktop=document.querySelector('#desktop'),theme=document.querySelector('#theme')
let small=innerWidth<760
function resize(){
  const w=stage.clientWidth,h=stage.clientHeight
  const screen=innerWidth<690
  const width=small?(screen?w:393):Math.max(1100,Math.min(w,1490))
  const height=small?(screen?h:852):Math.max(760,Math.min(h,948))
  const ratio=Math.min(1,w/width,h/height)
  frame.style.width=width+'px'
  frame.style.height=height+'px'
  frame.style.transform='translate(-50%,-50%) scale('+ratio+')'
  document.body.classList.toggle('phone',small)
  desktop.setAttribute('aria-pressed',String(!small))
  phone.setAttribute('aria-pressed',String(small))
}
new ResizeObserver(resize).observe(stage)
phone.onclick=()=>{small=true;resize()}
desktop.onclick=()=>{small=false;resize()}
theme.onclick=()=>app.contentWindow.postMessage('duckytwister-theme','*')
addEventListener('message',e=>{
  if(e.source!==app.contentWindow||!e.data?.duckytwisterTheme)return
  const light=e.data.duckytwisterTheme==='light'
  document.body.classList.toggle('light',light)
  theme.querySelector('span').textContent=light?'深色':'浅色'
})
resize()
app.srcdoc=${JSON.stringify(app).replaceAll('<', '\\u003c')}
</script></body></html>`
const licenses = await readFile('dist/THIRD-PARTY-NOTICES.txt', 'utf8')
await writeFile(join(out, 'Ducky Twister-preview.html'), html + '\n<!--\n' + licenses.replaceAll('--', '—') + '\n-->')
console.log('Offline review', Buffer.byteLength(html), 'bytes')
