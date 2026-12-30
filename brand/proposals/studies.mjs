import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { font, glass, glyph, image, output, render, source } from './build.mjs'

export const studies = [
  {
    key: 'D',
    name: '一线游',
    medium: '单线简笔',
    caption: '一笔画出低头觅水、回身探看的神态。',
    graphic: `<path d="M12 60c7 8 20 13 34 12 16-1 27-10 27-23 0-7 4-11 12-14l-12-6c-4-8-11-12-19-9-8 3-12 10-10 17 2 7 9 10 14 6 3-3 0-7-5-7-12-1-21 20-38 18l-4-1" fill="none" stroke="currentColor" stroke-width="4.7" stroke-linecap="round" stroke-linejoin="round"/>`,
    compact: `<path d="M12 61c9 9 21 12 34 11 16-1 27-10 27-23 0-7 5-11 13-14l-13-6c-4-8-12-12-20-8-9 4-13 12-10 18 3 5 10 8 15 4 3-3 0-7-6-7-12-1-21 20-38 18" fill="none" stroke="currentColor" stroke-width="6.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    key: 'E',
    name: '划水',
    medium: '宽头马克笔',
    caption: '斜切笔端和干脆的水线，保留手绘的顿挫。',
    graphic: `<path d="m10 51 7-6c10 12 26 15 39 10 11-4 14-11 15-21 0-6-4-10-10-9-5 0-9 3-10 8l-9-2c1-12 13-18 24-17 12 2 19 12 17 24l10 3-4 8-9-2c-5 15-18 23-34 23-14 0-27-7-36-19Z"/><path d="m13 65 13 6c8 3 20 4 29 3l2 7c-17 4-31 0-47-8Z"/><path d="m59 35 7-2 1 5-6 2Z"/>`,
    compact: `<path d="m9 51 8-7c8 10 26 16 39 11 11-4 15-11 15-21 0-6-5-11-11-9-6 1-9 4-10 9l-9-3c1-12 14-19 25-17 12 2 19 12 17 24l11 3-4 9-10-3c-5 15-19 24-34 23-15 0-30-8-37-19Z"/><path d="m13 68 15 5c10 3 20 3 30 2l1 7c-18 3-34 0-48-7Z"/>`,
  },
  {
    key: 'F',
    name: '回墨',
    medium: '写意毛笔',
    caption: '顺锋掠过，回锋收笔。鸟藏在两道墨势里。',
    graphic: `<path fill-rule="evenodd" d="M6 62c10 1 22-1 36-12 12-10 16-24 27-27 8-2 16 2 22 8l-9-1c-2 0-3 2-4 4l10 3-11 3c-6 4-10 9-19 13-18 10-29 10-43 11l12 2c-8 2-14 0-21-4Zm27-2c14-2 25-8 32-15 4-4 8-10 11-12-5 1-9 6-12 9-10 9-20 15-31 18Z"/><path fill-rule="evenodd" d="M19 73c17 2 34-2 48-11 9-6 14-12 24-15-7 10-13 19-26 26-12 6-29 7-46 0Zm24 3c10 1 23-4 33-13-8 5-19 11-33 13Z"/>`,
    compact: `<path d="M6 62c13 1 23-2 38-14 11-10 14-22 26-25 8-2 15 2 21 8l-10-1-4 4 11 3-11 3c-6 7-12 10-20 15-16 9-35 12-51 7Z"/><path d="M18 74c18 0 36-5 49-13 9-6 16-12 24-14-8 11-16 21-28 27-12 6-31 7-45 0Z"/>`,
  },
  {
    key: 'G',
    name: '鸟信印',
    medium: '篆刻负形',
    caption: '方印里以刻痕留出鸟身，尾部延伸为回信。',
    graphic: `<path fill-rule="evenodd" d="M15 10l65 2 6 5-1 64-6 5-62-1-6-5 1-63Zm9 17 4 4-2 37 9 2v5l-15-2 1-47Zm39-7 13 1 1 19h-4l-2-15-8-1Zm-11 7H42v18l-7 7H25v11h27l11-9v-9l9-4-10-7-2-7Zm10 45 13-1 1-9h4l-1 13-17 1Z"/><path d="M52 33h5v5h-5Z"/>`,
    compact: `<path fill-rule="evenodd" d="M14 10h66l6 6v65l-6 5H16l-5-5V17Zm10 15h6v6h-4v38h12v5H20V26Zm27 2H41v17l-7 7H25v13h27l11-9V45l10-4-10-7-3-7Zm23 34h6v14H62v-5h11Z"/>`,
  },
  {
    key: 'H',
    name: '裁风',
    medium: '艺术剪纸',
    caption: '用几刀硬朗的折角，剪出鸟首、翅膀和风口。',
    graphic: `<path fill-rule="evenodd" d="m7 59 23-13 13 3 11-24 11-8 15 3 3 10 11 6-13 7-6 19-14 12-22 5Zm24 1 10 12 20-9 11-17-18 9Zm39-32 6 1-3-6Z"/><path d="m16 45 14-14 12 9-12 3Z"/>`,
    compact: `<path fill-rule="evenodd" d="m7 59 23-13 13 3 11-24 11-8 15 3 3 10 11 6-13 7-6 19-14 12-22 5Zm24 1 10 13 20-10 11-18-18 9Z"/>`,
  },
  {
    key: 'I',
    name: '鸣号',
    medium: '活字构成',
    caption: '圆点、斜角和短横排成一只发出问候的鸟。',
    graphic: `<circle cx="61" cy="35.5" r="14.5"/><path d="m80 30 13 7.5L80 45Z"/><path d="M15 50h53l-8 13H26c-6 0-11-5-11-11Zm19 19h25l-6 9H26Z"/><path d="M4 37h24l8 8H12Z"/>`,
    compact: `<circle cx="61" cy="35" r="15"/><path d="m81 29 13 8-13 8ZM14 51h54l-8 13H27c-7 0-13-5-13-12Zm17 19h27l-5 8H24ZM4 36h24l8 9H12Z"/>`,
  },
]

const artwork = (code, size, alt = '') =>
  `<img src="${image(code)}" width="${size}" height="${size}" alt="${alt}">`

function variant(study) {
  return `<article><header><span>${study.key}</span><div><h2>${study.name}</h2><p>${study.medium}</p></div></header>
    <div class="tiles"><section class="solid">${artwork(glyph(study), 100, study.name)}</section><section class="light">${artwork(glass(study), 84)}</section><section class="dark">${artwork(glass(study, 'dark'), 84)}</section></div>
    <div class="details"><p>${study.caption}</p><div>${artwork(glyph(study, 'light', true), 16)}${artwork(glyph(study), 24)}<small>16 / 24 px</small></div></div></article>`
}

function sheet() {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>太鸟转转转 · 艺术风格扩展</title><style>
    :root{font:15px ${font};color:#181818;background:#eee}*{box-sizing:border-box}body{margin:0;padding:39px 48px;background:radial-gradient(ellipse at 17% -9%,#fff,transparent 54%),linear-gradient(142deg,#f5f5f5,#e7e7e7)}h1,h2,p{margin:0}main{max-width:1440px;margin:auto}aside{display:flex;align-items:end;justify-content:space-between;gap:17px;margin-bottom:20px}aside h1{font-size:46px;line-height:1.14;letter-spacing:-.053em}aside p{font-size:15px;color:#4e4e4e;margin-top:4px}aside strong{font-size:18px}
    .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:15px}article{padding:15px 16px;background:#f9f9f9d6;border:1px solid #fff;border-radius:18px;box-shadow:0 6px 18px #00000012}header{display:flex;align-items:center;gap:10px;margin-bottom:10px}header span{display:grid;place-items:center;width:32px;height:32px;border:1px solid #b1b1b1;border-radius:8px;font-weight:660}header h2{line-height:1.1;font-size:19px}header p{font-size:12px;color:#505050;margin-top:2px}
    .tiles{display:grid;grid-template-columns:1.16fr 1fr 1fr;gap:1px;overflow:hidden;border-radius:10px}.tiles section{height:115px;display:grid;place-items:center}.solid{background:#f0f0f0}.light{background:radial-gradient(ellipse at 23% 9%,#fff,#dcdcdc)}.dark{background:radial-gradient(ellipse at 23% 9%,#494949,#1b1b1b)}.details{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0 0}.details p{font-size:11px;line-height:1.5;color:#414141}.details>div{display:flex;align-items:center;gap:5px;white-space:nowrap;flex:none}.details small{font-size:10px;color:#4d4d4d}.key{color:#565656;font-size:12px;margin:15px 0 0}
  </style><main><aside><div><h1>太鸟转转转</h1><p>品牌标志提案 · 艺术风格扩展</p></div><strong>Ducky Twister</strong></aside><div class="grid">${studies.map(variant).join('')}</div><p class="key">每款依次展示纯黑标记、浅色磨砂、深色磨砂及小尺寸效果。</p></main></html>`
}

async function build() {
  await mkdir(output, { recursive: true })
  for (const study of studies) {
    const folder = join(source, study.key)
    await mkdir(folder, { recursive: true })
    await Promise.all([
      writeFile(join(folder, 'mark-black.svg'), glyph(study)),
      writeFile(join(folder, 'mark-white.svg'), glyph(study, 'dark')),
      writeFile(join(folder, 'small-black.svg'), glyph(study, 'light', true)),
      writeFile(join(folder, 'small-white.svg'), glyph(study, 'dark', true)),
      writeFile(join(folder, 'glass-light.svg'), glass(study)),
      writeFile(join(folder, 'glass-dark.svg'), glass(study, 'dark')),
    ])
  }
  await render(sheet(), 'Brand-Studies.png', 1440, 700)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await build()
