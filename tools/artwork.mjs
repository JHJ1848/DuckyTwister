import sharp from 'sharp'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const art = 'public/art'
const brand = 'brand/selected'
const delivery = 'artifacts/brand/selected'
const pngSizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const windowsSizes = pngSizes.filter((size) => size <= 256)

await Promise.all([art, delivery].map((folder) => mkdir(folder, { recursive: true })))

const variants = ['mark-black', 'mark-white', 'small-black', 'small-white', 'glass-light', 'glass-dark']
const [black, white, smallBlack, smallWhite, glassLight, glassDark] = await Promise.all(
  variants.map((name) => readFile(join(brand, name + '.svg'), 'utf8')),
)

function body(svg) {
  return svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')).trim()
}

function vector(size, label, contents) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${label}">\n${contents}\n</svg>\n`
}

function fixedBadge(dark) {
  return vector(
    96,
    '太鸟转转转',
    `  <rect x="3" y="3" width="90" height="90" rx="22" fill="${dark ? '#171717' : '#f2f2f2'}"/>
  <g transform="translate(9 9) scale(.8125)">${body(dark ? smallWhite : smallBlack)}</g>`,
  )
}

// Android's common safe area is a centered circle of diameter 66 dp.
const foregroundMark = `<g transform="translate(20.88 20.88) scale(.69)">${body(white)}</g>`
const foreground = vector(108, '映鸟 Android 图标前景', foregroundMark)
const badge = vector(
  108,
  '太鸟转转转',
  `  <defs><linearGradient id="badge" x1="0" y1="0" x2="1" y2="1">
    <stop stop-color="#454545"/><stop offset=".52" stop-color="#262626"/><stop offset="1" stop-color="#151515"/>
  </linearGradient></defs>
  <rect width="108" height="108" fill="url(#badge)"/>
  ${foregroundMark}`,
)
const favicon = vector(
  96,
  '映鸟',
  `  <style>.tab-mark g{fill:#171717}@media(prefers-color-scheme:dark){.tab-mark g{fill:#f4f4f4}}</style>
  <g class="tab-mark">${body(smallBlack)}</g>`,
)

function raster(svg, size) {
  const output = svg.replace(/width="[0-9]+" height="[0-9]+"/, `width="${size}" height="${size}"`)
  return sharp(Buffer.from(output))
}

function themedIcon(dark, size) {
  return size <= 32 ? fixedBadge(dark) : dark ? glassDark : glassLight
}

async function ico(sizes, artForSize) {
  const images = await Promise.all(sizes.map((size) => raster(artForSize(size), size).png().toBuffer()))
  const directory = Buffer.alloc(6 + 16 * sizes.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(sizes.length, 4)
  let offset = directory.length
  for (const [index, image] of images.entries()) {
    const start = 6 + index * 16
    directory[start] = directory[start + 1] = sizes[index] % 256
    directory.writeUInt16LE(1, start + 4)
    directory.writeUInt16LE(32, start + 6)
    directory.writeUInt32LE(image.length, start + 8)
    directory.writeUInt32LE(offset, start + 12)
    offset += image.length
  }
  return Buffer.concat([directory, ...images])
}

const vectorFiles = [
  ['assets/badge.svg', badge],
  [join(art, 'duckytwister.svg'), glassLight],
  [join(art, 'duckytwister-dark.svg'), glassDark],
  [join(art, 'favicon.svg'), favicon],
  ['brand/android-foreground.svg', foreground],
]
const trayModes = [
  ['light', smallBlack],
  ['dark', smallWhite],
]

await Promise.all([
  ...vectorFiles.flatMap(([path, svg]) => [
    writeFile(path, svg),
    writeFile(join(delivery, basename(path)), svg),
  ]),
  raster(badge, 1024).removeAlpha().png().toFile('assets/icon.png'),
  raster(badge, 1024).removeAlpha().png().toFile(join(delivery, 'app-icon-opaque-1024.png')),
  ...[192, 512].map((size) =>
    raster(badge, size)
      .removeAlpha()
      .png()
      .toFile(join(art, `icon-${size}.png`)),
  ),
  raster(foreground, 432).png().toFile('brand/android-foreground.png'),
  raster(foreground, 432).png().toFile(join(delivery, 'android-foreground.png')),
  ...trayModes.flatMap(([theme, svg]) => [
    raster(svg, 32).png().toFile(`assets/tray-${theme}.png`),
    raster(svg, 32)
      .png()
      .toFile(join(delivery, `tray-${theme}.png`)),
  ]),
  ...variants.map((name, index) =>
    writeFile(
      join(delivery, name + '.svg'),
      [black, white, smallBlack, smallWhite, glassLight, glassDark][index],
    ),
  ),
  ...pngSizes.flatMap((size) => [
    raster(themedIcon(false, size), size)
      .png()
      .toFile(join(delivery, `icon-light-${size}.png`)),
    raster(themedIcon(true, size), size)
      .png()
      .toFile(join(delivery, `icon-dark-${size}.png`)),
    raster(size <= 32 ? smallBlack : black, size)
      .png()
      .toFile(join(delivery, `mark-black-${size}.png`)),
    raster(size <= 32 ? smallWhite : white, size)
      .png()
      .toFile(join(delivery, `mark-white-${size}.png`)),
  ]),
])

const [icon, tabIcon, ...trayIcons] = await Promise.all([
  ico(windowsSizes, (size) => themedIcon(true, size)),
  ico([16, 24, 32, 48], () => fixedBadge(true)),
  ...trayModes.map(([, svg]) => ico([16, 24, 32, 48], () => svg)),
])
await Promise.all([
  writeFile('assets/icon.ico', icon),
  writeFile(join(delivery, 'icon.ico'), icon),
  writeFile(join(art, 'favicon.ico'), tabIcon),
  writeFile(join(delivery, 'favicon.ico'), tabIcon),
  ...trayIcons.map((tray, index) => writeFile(join(delivery, `tray-${trayModes[index][0]}.ico`), tray)),
])

if (process.argv.includes('--icons-only')) process.exit(0)

// The source is a 4×4 atlas. Inset the sampling rectangle by 1% to avoid neighboring cells.
const atlas = sharp('assets/portraits.png')
const { width, height } = await atlas.metadata()
for (let i = 0; i < 12; i++) {
  const path = 'avatar-' + i
  await atlas
    .clone()
    .extract({
      left: Math.round((width / 4) * (i % 4)) + 3,
      top: Math.round((height / 4) * Math.floor(i / 4)) + 3,
      width: Math.floor(width / 4) - 6,
      height: Math.floor(height / 4) - 6,
    })
    .resize(128)
    .webp({ quality: 86 })
    .toFile('public/art/' + path + '.webp')
}
for (const [name, size, quality] of [
  ['coast', 1600, 84],
  ['coast-small', 720, 82],
]) {
  await sharp('assets/coast.png')
    .resize(size)
    .webp({ quality })
    .toFile('public/art/' + name + '.webp')
}

await import('./portraits.mjs')
