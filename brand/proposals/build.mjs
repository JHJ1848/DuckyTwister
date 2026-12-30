import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

export const source = dirname(fileURLToPath(import.meta.url))
export const output = resolve(source, '../../artifacts/brand')
export const concepts = [
  {
    key: 'A',
    name: '回翼',
    caption: '用向上回折的翼线，让鸟形带出旋转。',
    graphic: `<path fill-rule="evenodd" d="M11 62c12 2 21-1 30-9-13 0-22-5-26-14 10 5 21 5 30-2 8-6 10-16 19-19 10-4 21 2 23 12l7 5-8 7c0 13-9 25-22 30-17 6-40 3-53-10Zm12 0c12 7 29 7 39 0 7-5 9-13 3-19-1 9-8 15-16 18-9 4-18 4-26 1Zm50-34a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Z"/>`,
    compact: `<path fill-rule="evenodd" d="M8 61c12 2 23-2 31-9-12-1-21-6-25-15 13 5 26 3 34-5 6-7 8-14 17-16 10-2 20 4 22 14l7 6-8 7c-1 14-11 26-25 31-18 5-39 0-53-13Zm15 1c12 8 28 9 39 0 7-5 9-13 3-20-4 13-19 22-42 20Z"/>`,
  },
  {
    key: 'B',
    name: '映鸟',
    caption: '气泡先辨认出聊天，留白里再发现小鸟。',
    graphic: `<path fill-rule="evenodd" d="M48 13c24 0 42 12 42 30s-17 31-40 31h-8L25 85l1-15C13 65 6 55 6 43c0-18 19-30 42-30ZM25 48c5 10 13 15 24 15 12 0 22-6 24-17l8-4-9-5c-2-8-9-13-17-11-7 1-12 7-12 14-4 7-10 10-18 8Z"/><circle cx="62" cy="35.5" r="2.3"/>`,
    compact: `<path fill-rule="evenodd" d="M48 12c24 0 42 13 42 32S73 75 49 75h-8L24 86l1-16C13 65 6 55 6 44c0-19 18-32 42-32ZM22 48c4 11 14 17 26 17 13 0 22-6 25-17l10-6-11-6c-2-8-10-13-18-11-8 2-12 8-12 15-5 7-11 10-20 8Z"/>`,
  },
  {
    key: 'C',
    name: '双旋',
    caption: '两片折翼相向回转，让留白成为旋涡的中心。',
    graphic: `<path d="M87 25c-15-8-34-6-48 4-10 7-15 17-14 27 9-7 20-10 29-8l8-10c4-6 13-10 25-13Z"/><path transform="rotate(180 48 48)" d="M87 25c-15-8-34-6-48 4-10 7-15 17-14 27 9-7 20-10 29-8l8-10c4-6 13-10 25-13Z"/>`,
    compact: `<path d="M87 24c-17-7-34-5-48 5-9 6-14 14-15 24 10-6 20-8 29-7l8-10c6-6 15-9 26-12Z"/><path transform="rotate(180 48 48)" d="M87 24c-17-7-34-5-48 5-9 6-14 14-15 24 10-6 20-8 29-7l8-10c6-6 15-9 26-12Z"/>`,
  },
]

export function glyph(concept, theme = 'light', compact = false) {
  const fill = theme === 'dark' ? '#fff' : '#000'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="96" height="96" role="img" aria-label="${concept.name}">
  <g fill="${fill}" color="${fill}">${compact ? concept.compact : concept.graphic}</g>
</svg>\n`
}

export function glass(concept, theme = 'light') {
  const dark = theme === 'dark'
  const palette = dark
    ? {
        top: '#555',
        mid: '#303030',
        bottom: '#181818',
        edge: '#bfbfbf',
        shine: '#fff',
        ink: '#fafafa',
        shadow: '.46',
      }
    : {
        top: '#fff',
        mid: '#ededed',
        bottom: '#cfcfcf',
        edge: '#fff',
        shine: '#fff',
        ink: '#141414',
        shadow: '.22',
      }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="${concept.name}磨砂图标">
  <defs>
    <linearGradient id="surface" x1="0" y1="0" x2=".94" y2="1" gradientUnits="objectBoundingBox">
      <stop stop-color="${palette.top}"/><stop offset=".5" stop-color="${palette.mid}"/><stop offset="1" stop-color="${palette.bottom}"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2=".72" y2="1">
      <stop stop-color="${palette.edge}" stop-opacity="${dark ? '.84' : '.96'}"/>
      <stop offset=".45" stop-color="${palette.edge}" stop-opacity="${dark ? '.2' : '.6'}"/>
      <stop offset="1" stop-color="${dark ? '#dedede' : '#626262'}" stop-opacity="${dark ? '.22' : '.25'}"/>
    </linearGradient>
    <radialGradient id="light" cx=".1" cy=".03" r=".85">
      <stop stop-color="${palette.shine}" stop-opacity="${dark ? '.22' : '.58'}"/><stop offset="1" stop-color="${palette.shine}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="glint" x1="0" y1="0" x2="1" y2=".3">
      <stop stop-color="#fff" stop-opacity="0"/><stop offset=".46" stop-color="#fff" stop-opacity="${dark ? '.41' : '.80'}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <filter id="shadow" x="-.2" y="-.18" width="1.4" height="1.48" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#000" flood-opacity="${palette.shadow}"/>
    </filter>
  </defs>
  <rect x="11" y="10" width="106" height="106" rx="27" fill="url(#surface)" fill-opacity=".96" filter="url(#shadow)"/>
  <rect x="11" y="10" width="106" height="106" rx="27" fill="url(#light)" stroke="url(#rim)" stroke-width="1.25"/>
  <path d="M13 84c0 17 11 29 28 29h47c17 0 27-12 27-28" fill="none" stroke="${dark ? '#080808' : '#777'}" stroke-opacity="${dark ? '.44' : '.17'}" stroke-width="1.05"/>
  <path d="M24 21c5-5 11-8 19-8h38c8 0 15 3 20 8" fill="none" stroke="url(#glint)" stroke-width="1.1"/>
  <g fill="${palette.ink}" color="${palette.ink}" transform="translate(26.6 24.6) scale(.78)">${concept.graphic}</g>
</svg>\n`
}

export const font = `'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI','PingFang SC',sans-serif`
export const image = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`

function artwork(concept, theme, size) {
  return `<img src="${image(glass(concept, theme))}" width="${size}" height="${size}" alt="${concept.name}">`
}

function parallel(concept) {
  const versions = ['light', 'dark']
  return `<article>
    <header><span class="letter">${concept.key}</span><div><h2>${concept.name}</h2><p>${concept.caption}</p></div></header>
    <div class="pair">${versions.map((theme) => `<div class="swatch ${theme}"><span>${theme === 'light' ? '浅色磨砂' : '深色磨砂'}</span>${artwork(concept, theme, 142)}</div>`).join('')}</div>
    <div class="variants">${versions.map((theme) => `<div class="variant ${theme}"><img src="${image(glyph(concept, theme))}" width="50" height="50" alt="${concept.name}"><span>${theme === 'light' ? '纯黑' : '纯白'}</span></div>`).join('')}</div>
    <div class="sizes"><div class="size-label">小尺寸预览</div>${[16, 24, 32].map((size) => `<div><img src="${image(glyph(concept, 'light', size === 16))}" width="${size}" height="${size}" alt=""><span>${size} px</span></div>`).join('')}</div>
  </article>`
}

function comparison() {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>太鸟转转转 · 品牌标志提案</title><style>
  :root{font:15px ${font};color:#171717;background:#eeeeee}*{box-sizing:border-box}body{margin:0;padding:52px 56px;background:radial-gradient(ellipse at 26% -12%,#fff 8%,transparent 56%),linear-gradient(139deg,#f4f4f4,#e6e6e6)}
  h1,h2,p{margin:0}main{max-width:1490px;margin:0 auto}aside{display:flex;align-items:end;justify-content:space-between;gap:20px;margin-bottom:30px}h1{font-size:55px;font-weight:760;letter-spacing:-.06em;line-height:1.11}aside p{margin-top:9px;color:#545454;font-size:17px}aside strong{display:block;font-size:24px;font-weight:650;letter-spacing:-.025em;white-space:nowrap}aside div:last-child{padding-bottom:2px;text-align:right}aside div:last-child p{font-size:13px;margin-top:4px}
  section{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}article{display:grid;align-content:start;gap:13px;padding:20px;background:#fafafae8;border:1px solid #fff;border-radius:22px;box-shadow:0 2px 4px #00000008,0 10px 30px #00000012}header{display:flex;gap:12px;align-items:center;min-height:53px}header h2{font-size:22px;letter-spacing:.01em}header p{color:#4d4d4d;font-size:13px;margin:2px 0 0;line-height:1.45}.letter{display:grid;place-items:center;width:36px;height:36px;border:1px solid #afafaf;border-radius:9px;font-size:18px;font-weight:680;flex:none}
  .pair,.variants{display:grid;grid-template-columns:1fr 1fr;gap:1px;overflow:hidden;border-radius:14px}.swatch{position:relative;display:grid;place-items:center;height:202px;padding-top:14px}.swatch img{display:block}.swatch span{position:absolute;top:14px;left:14px;font-size:12px}.light{background:radial-gradient(ellipse at 15% 2%,#fff,#ddd);color:#2f2f2f}.dark{background:radial-gradient(ellipse at 19% 6%,#404040,#141414);color:#ededed}.variant{display:flex;align-items:center;justify-content:center;gap:6px;height:58px;font-size:12px}
  .sizes{display:grid;grid-template-columns:minmax(85px,1fr) repeat(3,minmax(38px,auto));gap:10px;align-items:center;min-height:59px;padding:3px 4px 0;border-top:1px solid #dedede;color:#494949}.size-label{font-size:12px}.sizes>div:not(:first-child){display:grid;grid-template-rows:32px 14px;place-items:center;font-size:10px;font-variant-numeric:tabular-nums}.sizes img{display:block}
  </style><main><aside><div><h1>太鸟转转转</h1><p>品牌标志提案</p></div><div><strong>Ducky Twister</strong><p>黑白标记 · 深浅磨砂应用图标</p></div></aside><section>${concepts.map(parallel).join('')}</section></main></html>`
}

export async function render(html, filename, width, height) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    await page.setContent(html)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(Array.from(document.images, (img) => img.decode()))
    })
    await page.screenshot({ path: join(output, filename), fullPage: true })
  } finally {
    await browser.close()
  }
}

async function build() {
  await mkdir(output, { recursive: true })
  for (const concept of concepts) {
    const folder = join(source, concept.key)
    await mkdir(folder, { recursive: true })
    await Promise.all([
      writeFile(join(folder, 'mark-black.svg'), glyph(concept, 'light')),
      writeFile(join(folder, 'mark-white.svg'), glyph(concept, 'dark')),
      writeFile(join(folder, 'small-black.svg'), glyph(concept, 'light', true)),
      writeFile(join(folder, 'small-white.svg'), glyph(concept, 'dark', true)),
      writeFile(join(folder, 'glass-light.svg'), glass(concept, 'light')),
      writeFile(join(folder, 'glass-dark.svg'), glass(concept, 'dark')),
    ])
  }
  await render(comparison(), 'Brand-Proposals.png', 1440, 700)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await build()
