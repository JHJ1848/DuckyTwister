import sharp from 'sharp'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
await mkdir('public/art', { recursive: true })

const badge = await readFile('assets/badge.svg', 'utf8')
await sharp(Buffer.from(badge)).removeAlpha().png().toFile('assets/icon.png')
const rounded = Buffer.from(badge.replace('<rect ', '<rect rx="25" '))
await writeFile('public/art/duckytwister.svg', rounded)
for (const size of [192, 512]) {
  await sharp(Buffer.from(badge))
    .resize(size)
    .png()
    .toFile('public/art/icon-' + size + '.png')
}
const sizes = [16, 24, 32, 48, 64, 128, 256]
const icons = await Promise.all(sizes.map((w) => sharp(rounded).resize(w).png().toBuffer()))
const headers = Buffer.alloc(6 + 16 * icons.length)
headers.writeUInt16LE(1, 2)
headers.writeUInt16LE(icons.length, 4)
let offset = headers.length
for (const [i, data] of icons.entries()) {
  const start = 6 + i * 16
  headers[start] = headers[start + 1] = sizes[i] % 256
  headers.writeUInt16LE(1, start + 4)
  headers.writeUInt16LE(32, start + 6)
  headers.writeUInt32LE(data.length, start + 8)
  headers.writeUInt32LE(offset, start + 12)
  offset += data.length
}
await writeFile('assets/icon.ico', Buffer.concat([headers, ...icons]))

// The source is a 4×4 atlas. Inset the sampling rectangle by 1% to avoid neighboring cells.
const atlas = sharp('assets/portraits.png')
const { width, height } = await atlas.metadata()
for (let i = 0; i < 16; i++) {
  const path = i < 12 ? 'avatar-' + i : 'room-' + (i - 12)
  await atlas
    .clone()
    .extract({
      left: Math.round((width / 4) * (i % 4)) + 3,
      top: Math.round((height / 4) * Math.floor(i / 4)) + 3,
      width: Math.floor(width / 4) - 6,
      height: Math.floor(height / 4) - 6,
    })
    .resize(i < 12 ? 128 : 176)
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
// Six compact, original room symbols. The illustrated covers share a printed-paper texture.
const landscapes = [
  [
    '#f08555',
    '<circle cx="50" cy="50" r="38" fill="#222637"/><g fill="none" stroke="#70717a" opacity=".6" stroke-width="1.5"><circle cx="50" cy="50" r="32"/><circle cx="50" cy="50" r="27"/><circle cx="50" cy="50" r="21"/></g><circle cx="50" cy="50" r="14" fill="#ffce66"/><circle cx="50" cy="50" r="3" fill="#2f2b30"/><path d="M85 8v31l-24 22" fill="none" stroke="#fff3d6" stroke-width="5"/>',
  ],
  [
    '#f3ca89',
    '<rect x="12" y="31" width="76" height="48" rx="7" fill="#353f41"/><path d="M12 50V36q0-6 6-6h17l4-8h22l4 8h17q6 0 6 6v14" fill="#fffae7"/><circle cx="51" cy="54" r="21" fill="#233136" stroke="#a1b2ae" stroke-width="4"/><circle cx="51" cy="54" r="13" fill="#598182"/><circle cx="56" cy="50" r="6" fill="#ddf1d0"/><circle cx="23" cy="39" r="4" fill="#f27e50"/>',
  ],
  [
    '#9bb89b',
    '<path d="M-10 80Q42 30 105 60v55H-8" fill="#507865"/><circle cx="69" cy="27" r="15" fill="#ffe9a4"/><path d="M26 21 7 66h36zM6 37-7 81h28zM93 18 72 74h42z" fill="#203f36"/><path d="m21 82 25-43 28 43Z" fill="#fee6a8"/><path d="m46 39 23 3 17 35-13 5Z" fill="#de7442"/><path d="m34 82 13-23 14 23Z" fill="#553c32"/>',
  ],
  [
    '#a8c9d4',
    '<path d="M22 44 20 15l20 11q10-4 19 0l22-11-3 29q13 29-7 37T31 81Q8 72 22 44Z" fill="#35323a"/><circle cx="36" cy="53" r="7" fill="#f6cc64"/><circle cx="64" cy="53" r="7" fill="#f6cc64"/><path d="M46 63h8l-4 5Z" fill="#efb998"/><path d="M0 57 27 63M0 70l27-2m46-5 27-6m-27 11 27 2" stroke="#fff2ca" stroke-width="2"/>',
  ],
  [
    '#f1b1af',
    '<path fill="#a94953" d="M0 78h100v22H0z"/><path d="M18 61 38 27h44v44H18" fill="#f9f1cb"/><path d="M13 61h60v14H13" fill="#3c6160"/><path d="M24 47h63v13H24" fill="#bd4f40"/><path d="M17 32h55v13H17" fill="#43507c"/><path stroke="#fff7d6" stroke-width="6" d="M23 38h48M31 53h53M20 68h52"/>',
  ],
  [
    '#313950',
    '<circle cx="50" cy="52" r="28" fill="#edaf73"/><path d="M22 53q25-2 52-21M30 71q23-2 48-19" stroke="#c67457" stroke-width="6"/><ellipse cx="50" cy="53" rx="48" ry="10" transform="rotate(-26 50 53)" fill="none" stroke="#ead2b6" stroke-width="4"/><path fill="#faefd1" d="m20 9 2 8 8 2-8 2-2 8-2-8-8-2 8-2zm62 59 2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>',
  ],
]
let random = 283
const grain = Buffer.from(
  Array.from({ length: 176 * 176 }, () => {
    random = (random * 16807) % 2147483647
    return 98 + Math.floor((random / 2147483647) * 62)
  }),
)
for (const [index, [bg, art]] of landscapes.entries()) {
  const cover =
    '<svg xmlns="http://www.w3.org/2000/svg" width="352" height="352" viewBox="0 0 100 100"><rect fill="' +
    bg +
    '" width="100" height="100"/>' +
    art +
    '</svg>'
  await sharp(Buffer.from(cover))
    .resize(176)
    .composite([{ input: grain, raw: { width: 176, height: 176, channels: 1 }, blend: 'soft-light' }])
    .webp({ quality: 90 })
    .toFile('public/art/room-' + (4 + index) + '.webp')
}
