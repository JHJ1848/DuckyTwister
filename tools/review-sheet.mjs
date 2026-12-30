// Present real, unmodified browser captures side by side. No external requests.
import { chromium } from 'playwright'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const source = resolve('output/screens04')
const folder = resolve('artifacts/review')
await mkdir(folder, { recursive: true })
const copies = {
  'chromium-desktop-login.png': 'Desktop-login.png',
  'chromium-desktop.png': 'Desktop-light.png',
  'chromium-desktop-dark.png': 'Desktop-dark.png',
  'chromium-desktop-menu.png': 'Desktop-menu.png',
  'chromium-desktop-empty.png': 'Desktop-empty.png',
  'chromium-desktop-recover.png': 'Desktop-recover.png',
  'chromium-desktop-account.png': 'Desktop-account.png',
  'chromium-desktop-compact-login.png': 'Desktop-compact-login.png',
  'chromium-desktop-report.png': 'Desktop-report.png',
  'webkit-phone-account.png': 'Phone-account.png',
  'webkit-phone-report.png': 'Phone-report.png',
  'webkit-phone-login.png': 'Phone-login.png',
  'webkit-phone-register.png': 'Phone-register.png',
  'webkit-phone-verify.png': 'Phone-verify.png',
  'webkit-phone-profile.png': 'Phone-profile.png',
  'webkit-phone-picker.png': 'Phone-avatars.png',
  'webkit-phone-empty.png': 'Phone-empty.png',
  'webkit-phone.png': 'Phone-light-WebKit.png',
  'webkit-phone-dark.png': 'Phone-dark-WebKit.png',
  'webkit-phone-menu.png': 'Phone-menu.png',
  'webkit-phone-settings.png': 'Phone-settings.png',
}
for (const [input, output] of Object.entries(copies)) {
  await copyFile(resolve(source, input), resolve(folder, output))
}
const data = async (path, mime = 'image/png') =>
  `data:${mime};base64,${(await readFile(path)).toString('base64')}`
const desktop = await data(resolve(folder, 'Desktop-light.png'))
const phone = await data(resolve(folder, 'Phone-dark-WebKit.png'))
const badge = await data(resolve('dist/art/duckytwister.svg'), 'image/svg+xml')
const forReadme = process.argv.includes('--readme')
if (forReadme) await mkdir('docs', { recursive: true })
const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: 1748, height: 966 },
    deviceScaleFactor: forReadme ? 1 : 2,
  })
  await page.context().setOffline(true)
  await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <style>
      *{box-sizing:border-box}body{margin:0;padding:0 46px;color:#2d2d2d;font-family:"Segoe UI","Microsoft YaHei UI",sans-serif;
        background:radial-gradient(ellipse at 85% -40%,#e9e9e9 0,transparent 68%),#f5f5f5;height:966px}
      header,main,span{display:flex;align-items:center}header{height:98px;gap:17px}
      header img{width:38px;height:38px}strong{font-size:25px;letter-spacing:2px}span{color:#686868;font-size:17px;
        padding-left:20px;border-left:1px solid #3e3e3e35;line-height:21px;letter-spacing:1px}
      small{margin-left:auto;color:#4a4a4a;font-weight:500;font-size:16px;letter-spacing:1px}
      main{align-items:start;justify-content:space-between}main img{display:block;height:820px;box-shadow:0 0 0 1px #54545410,0 12px 36px #3636361b}
      .desktop{border-radius:19px}.phone{border-radius:34px;box-shadow:0 0 0 6px #3b3b3b,0 0 0 7px #626262,0 14px 34px #0004}
    </style>
    <header><img src="${badge}" alt=""><strong>Ducky Twister</strong><span>太鸟转转转</span><small>黑白磨砂　0.4.0 R4</small></header>
    <main><img class="desktop" src="${desktop}" alt="电脑浅色界面"><img class="phone" src="${phone}" alt="手机深色界面"></main></html>`)
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map((img) => img.decode()))
  })
  await page.screenshot({ path: forReadme ? 'docs/preview.png' : resolve(folder, 'Ducky Twister-layout.png') })
  console.log('Desktop + WebKit phone comparison exported')
} finally {
  await browser.close()
}
