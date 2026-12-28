import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readPhotos, readSettings, type Config } from './files.js'
import { exportPage } from './page.js'
import { createRun, executeRun, listRuns, readRun } from './runs.js'
import { startServer } from './server.js'

const { positionals, values } = parseArgs({
  // pnpm passes its own "--" through to the script.
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  allowPositionals: true,
  options: {
    port: { type: 'string', default: '4400' },
    limit: { type: 'string' },
    model: { type: 'string', multiple: true },
    retry: { type: 'string' },
    out: { type: 'string', default: 'photo-bench.html' },
  },
})

async function runFromTerminal(): Promise<void> {
  const settings = await readSettings()
  const photos = await readPhotos()
  const names = (JSON.parse(settings.config) as Config).models.map((m) => m.name)
  const run = values.retry
    ? await readRun(values.retry)
    : await createRun(
        settings,
        photos.slice(0, Number(values.limit ?? photos.length)),
        values.model ?? names,
      )
  if (!run) throw new Error(`No run called ${values.retry}`)
  console.log(`Run ${run.id}: ${run.photos.length} photos, ${run.models.join(', ')}`)
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  const counts: Record<string, number> = {}
  let usd = 0
  const finished = await executeRun(run, photos, stop.signal, (result) => {
    usd += result.usd
    const key = `${result.model} ${result.status}`
    if (result.status === 'error' && !counts[key]) console.log(`${result.model}: ${result.error}`)
    counts[key] = (counts[key] ?? 0) + 1
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    if (total % 50 === 0) console.log(`${total} answers, $${usd.toFixed(3)}`)
  })
  console.log(finished.status, `$${usd.toFixed(4)}`, counts)
}

const command = positionals[0] ?? 'ui'
if (command === 'ui') {
  startServer(Number(values.port))
} else if (command === 'run') {
  await runFromTerminal()
} else if (command === 'export') {
  const id = positionals[1] ?? (await listRuns())[0]?.id
  if (!id) throw new Error('There are no runs yet')
  // pnpm runs this inside the package, so resolve against where the command was typed.
  const out = resolve(process.env.INIT_CWD ?? '.', values.out)
  await writeFile(out, await exportPage(id))
  console.log(`Wrote ${out}`)
} else {
  throw new Error(`Unknown command "${command}". Use ui, run or export.`)
}
