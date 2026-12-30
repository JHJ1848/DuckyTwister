/** Regenerate localized, skin-variant-free indexes after updating emojibase-data. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
const folder = new URL('./emoji/', import.meta.url)
await mkdir(folder, { recursive: true })
// Recent Unicode proposals display as missing glyphs on current Windows fonts.
const supported = new Set(
  JSON.parse(await readFile(new URL('../node_modules/emojibase-data/en/data.json', import.meta.url), 'utf8'))
    .filter((item) => item.version <= 15)
    .map((item) => item.hexcode),
)
const festival = new Set(Array.from('🎃🎄🎆🎇🧨✨🎈🎉🎊🎋🎍🎎🎏🎐🎑🧧🎀🎁🎗🎂🥂🍾🪅🪩🪔🎅🤶'))
for (const [lang, src] of Object.entries({ 'zh-CN': 'zh', 'zh-TW': 'zh-hant', en: 'en', ja: 'ja', ko: 'ko' })) {
  const data = JSON.parse(
    await readFile(new URL('../node_modules/emojibase-data/' + src + '/compact.json', import.meta.url), 'utf8'),
  )
  const list = []
  for (const { hexcode, unicode, group, label, tags } of data) {
    if (!supported.has(hexcode) || group === undefined || group === 2 || group === 9) continue
    const category = festival.has([...unicode][0])
      ? 8
      : /[❤💗💖💕💓💘💝💞💟💌💔♥💙💚💛🧡💜🖤🤍🤎🩷🩶🩵]/u.test(unicode)
        ? 7
        : [0, 1, -1, 2, 3, 5, 4, 6, 7][group]
    list.push([unicode, label, category, (tags || []).filter((tag) => !label.includes(tag)).join(' ')])
  }
  await writeFile(new URL(lang + '.json', folder), JSON.stringify(list))
  console.log(lang, list.length)
}
