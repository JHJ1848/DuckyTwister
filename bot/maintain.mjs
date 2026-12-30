// Only reachable via a trusted operator's container console, never via chat.
import { readFileSync } from 'node:fs'
import { config } from './config.mjs'
import { openQueue, receive } from './queue.mjs'
import { revise, converse, model } from './model.mjs'
import { activate, check, compile, readProgram } from './behavior.mjs'
process.umask(0o077)
const cfg = config()
const db = openQueue(cfg)
try {
  const action = process.argv[2]
  const current = await readProgram(cfg.data)
  if (action === 'status') {
    console.log(
      JSON.stringify({ model, effort: 'high', version: current.version, branches: current.rules.length }),
    )
  } else if (action === 'test') {
    // In-memory dry run of a synthetic question. No gateway or live queue.
    const tmp = openQueue({ ...cfg, data: ':memory:' })
    try {
      const result = await receive(
        tmp,
        { ...cfg, modelEnabled: false },
        {
          id: 1,
          userId: 1,
          private: false,
          text: readFileSync(0, 'utf8').trim().slice(0, 420),
          createdAt: Date.now(),
        },
      )
      console.log(JSON.stringify({ reply: result.reply }))
    } finally {
      tmp.close()
    }
  } else if (action === 'probe') {
    const t = Date.now()
    const result = await converse(
      cfg,
      db,
      { id: 1, private: false, userId: 0 },
      '给周五写一句十个字以内的冷笑话',
    )
    if (!result) throw Error()
    console.log(JSON.stringify({ model, effort: 'high', ms: Date.now() - t, chars: result.length }))
  } else if (action === 'rollback') {
    const old = await readProgram(cfg.data, true)
    console.log(await activate(cfg.data, old.source, current.version))
  } else if (action === 'evolve') {
    const goal = readFileSync(0, 'utf8').trim()
    const program = await check(compile(await revise(cfg, db, goal, current.rules)))
    console.log(
      JSON.stringify({
        version: await activate(cfg.data, program.source, current.version),
        rules: program.rules,
      }),
    )
  } else throw Error()
} catch {
  console.error('Maintenance failed. Check model connectivity, budget and program validation.')
  process.exitCode = 1
} finally {
  db.close()
}
