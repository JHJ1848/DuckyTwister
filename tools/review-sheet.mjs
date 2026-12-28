// Present real, unmodified browser captures side by side. No external requests.
import { chromium } from 'playwright'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const source = resolve('output/playwright')
const folder = resolve('artifacts/review')
await mkdir(folder, { recursive: true })
const copies = {
  'window.png': 'Desktop-dark.png',
  'light.png': 'Desktop-light.png',
  'webkit-phone-light.png': 'Phone-light-WebKit.png',
  'webkit-phone.png': 'Phone-dark-WebKit.png',
  'webkit-rooms.png': 'Phone-rooms-WebKit.png',
}
for (const [input, output] of Object.entries(copies)) {
  await copyFile(resolve(source, input), resolve(folder, output))
}
const data = async (path, mime = 'image/png') => `data:${mime};base64,${(await readFile(path)).toString('base64')}`
const desktop = await data(resolve(folder, 'Desktop-dark.png'))
const phone = await data(resolve(folder, 'Phone-light-WebKit.png'))
const badge = await data(resolve('dist/art/duckytwister.svg'), 'image/svg+xml')
const forReadme = process.argv.includes('--readme')
if (forReadme) await mkdir('docs', { recursive: true })
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1748, height: 966 }, deviceScaleFactor: forReadme ? 1 : 2 })
  await page.context().setOffline(true)
  await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <style>
      *{box-sizing:border-box}body{margin:0;padding:0 46px;color:#f6faf9;font-family:"Segoe UI","Microsoft YaHei UI",sans-serif;
        background:radial-gradient(ellipse at 85% -30%,#34403f 0,transparent 58%),#101316;height:966px}
      header,main,span{display:flex;align-items:center}header{height:98px;gap:17px}
      header img{width:38px;height:38px}strong{font-size:25px;letter-spacing:2px}span{color:#b9c3c2;font-size:17px;
        padding-left:20px;border-left:1px solid #ffffff35;line-height:21px;letter-spacing:1px}
      small{margin-left:auto;color:#d9dfde;font-weight:500;font-size:16px;letter-spacing:1px}
      main{align-items:start;justify-content:space-between}main img{display:block;height:820px;box-shadow:0 0 0 1px #ffffff20,0 12px 36px #0003}
      .desktop{border-radius:19px}.phone{border-radius:34px;box-shadow:0 0 0 6px #343b3d,0 0 0 7px #5a6264,0 14px 34px #0004}
    </style>
    <header><img src="${badge}" alt=""><strong>Ducky Twister</strong><span>太鸟转转转聊天室</span><small>内测预览　0.1.0</small></header>
    <main><img class="desktop" src="${desktop}" alt="电脑深色界面"><img class="phone" src="${phone}" alt="手机浅色界面"></main></html>`)
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map((img) => img.decode()))
  })
  await page.screenshot({ path: forReadme ? 'docs/preview.png' : resolve(folder, 'Ducky Twister-layout.png') })
  console.log('Desktop + WebKit phone comparison exported')
} finally {
  await browser.close()
}
