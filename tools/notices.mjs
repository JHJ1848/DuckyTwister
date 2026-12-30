import { readFile, writeFile } from 'node:fs/promises'
const sections = []
for (const id of ['react', 'react-dom', 'scheduler', 'lucide-react','emojibase-data']) {
  const dir = 'node_modules/' + id
  const { version } = JSON.parse(await readFile(dir + '/package.json', 'utf8'))
  const license = await readFile(dir + '/LICENSE', 'utf8')
  sections.push(id + ' ' + version + '\n\n' + license.trim())
}
const folder = process.argv.includes('--server')
  ? 'output/server-web'
  : process.argv.includes('--local') ? 'output/local-web' : 'dist'
await writeFile(folder + '/THIRD-PARTY-NOTICES.txt', sections.join('\n\n' + '-'.repeat(60) + '\n\n') + '\n')
