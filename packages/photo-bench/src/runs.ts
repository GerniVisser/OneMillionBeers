import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { Ajv2020 } from 'ajv/dist/2020.js'
import {
  DATA,
  readJson,
  writeJson,
  type Config,
  type ModelConfig,
  type Photo,
  type Settings,
} from './files.js'
import { loadPhoto } from './photos.js'
import { createAsk, missingKey, type Ask } from './providers.js'
import type { Result } from './score.js'

export interface Run {
  id: string
  startedAt: string
  status: 'running' | 'finished' | 'stopped' | 'spend_limit' | 'interrupted'
  models: string[]
  photos: string[]
  settings: Settings
}

const RUNS = join(DATA, 'runs')
const runFile = (id: string): string => join(RUNS, id, 'run.json')
const resultsFile = (id: string): string => join(RUNS, id, 'results.jsonl')

export function parseSettings(settings: Settings): {
  config: Config
  schema: Record<string, unknown>
} {
  const schema = JSON.parse(settings.schema) as Record<string, unknown>
  new Ajv2020({ strict: false }).compile(schema)
  return { schema, config: JSON.parse(settings.config) as Config }
}

/** The latest answer per photo and model, so a retried failure replaces the old one. */
export async function readResults(id: string): Promise<Result[]> {
  const text = await readFile(resultsFile(id), 'utf8').catch(() => '')
  const latest = new Map<string, Result>()
  for (const line of text.split('\n')) {
    if (!line) continue
    const result = JSON.parse(line) as Result
    latest.set(`${result.model}/${result.photo}`, result)
  }
  return [...latest.values()]
}

export const saveRun = (run: Run): Promise<void> => writeJson(runFile(run.id), run)

export async function readRun(id: string): Promise<Run | null> {
  return /^[\w-]+$/.test(id) ? readJson<Run | null>(runFile(id), null) : null
}

export async function listRuns(): Promise<Run[]> {
  const ids = await readdir(RUNS).catch(() => [])
  const runs = await Promise.all(ids.map(readRun))
  return runs.filter((r) => r !== null).sort((a, b) => b.id.localeCompare(a.id))
}

function requireKeys(models: ModelConfig[]): void {
  const missing = models.map(missingKey).filter((k) => k !== null)
  if (missing.length) throw new Error(`Missing in .env.local: ${[...new Set(missing)].join(', ')}`)
}

export async function createRun(
  settings: Settings,
  photos: Photo[],
  models: string[],
): Promise<Run> {
  const { config } = parseSettings(settings)
  const chosen = config.models.filter((m) => models.includes(m.name))
  if (!chosen.length || !photos.length) throw new Error('Pick at least one model and one photo')
  requireKeys(chosen)
  const startedAt = new Date().toISOString()
  const run: Run = {
    id: startedAt.slice(0, 19).replace(/[-:]/g, '').replace('T', '-'),
    startedAt,
    status: 'running',
    models: chosen.map((m) => m.name),
    photos: photos.map((p) => p.id),
    settings,
  }
  if (await readRun(run.id)) throw new Error('A run started this second already exists')
  await mkdir(join(RUNS, run.id), { recursive: true })
  await saveRun(run)
  return run
}

/** Runs whatever the run is still missing, so calling it again retries only the failures. */
export async function executeRun(
  run: Run,
  allPhotos: Photo[],
  signal: AbortSignal,
  onResult: (result: Result) => void = () => {},
  makeAsk: typeof createAsk = createAsk,
): Promise<Run> {
  const { config, schema } = parseSettings(run.settings)
  const models = config.models.filter((m) => run.models.includes(m.name))
  if (makeAsk === createAsk) {
    requireKeys(models)
  }
  const validate = new Ajv2020({ strict: false }).compile(schema)
  const byId = new Map(allPhotos.map((p) => [p.id, p]))
  const previous = await readResults(run.id)
  const done = new Set(
    previous.filter((r) => r.status !== 'error').map((r) => `${r.model}/${r.photo}`),
  )
  let spent = previous.reduce((sum, r) => sum + r.usd, 0)
  const overBudget = (): boolean => spent >= config.max_usd_per_run
  await saveRun({ ...run, status: 'running' })

  // No credit or a rejected key fails every later request too, so stop instead of using them up.
  let fatal: string | null = null

  const one = async (ask: Ask, model: string, photo: Photo): Promise<Result> => {
    const result: Result = {
      photo: photo.id,
      model,
      status: 'error',
      ms: 0,
      tokens_in: 0,
      tokens_out: 0,
      usd: 0,
    }
    try {
      const jpeg = await loadPhoto(photo, config.image_px)
      const start = performance.now()
      const answer = await ask(jpeg, signal)
      result.ms = Math.round(performance.now() - start)
      result.tokens_in = answer.tokensIn
      result.tokens_out = answer.tokensOut
      result.usd = answer.usd
      if (answer.refused) return { ...result, status: 'refused' }
      try {
        result.output = JSON.parse(answer.text)
      } catch {
        return { ...result, status: 'invalid', error: answer.text.slice(0, 500) || 'Empty answer' }
      }
      // Without an enforced schema a model may wrap its one answer in a list. That is safe to undo.
      if (Array.isArray(result.output) && result.output.length === 1) {
        result.output = result.output[0]
        result.unwrapped = true
      }
      if (validate(result.output)) return { ...result, status: 'ok' }
      const problem = validate.errors?.[0]
      return {
        ...result,
        status: 'invalid',
        error: `${problem?.instancePath ?? ''} ${problem?.message ?? ''}`.trim(),
      }
    } catch (err) {
      const { status } = err as { status?: number }
      if (status === 401 || status === 402) fatal = (err as Error).message
      return { ...result, error: (err as Error).message.slice(0, 500) }
    }
  }

  await Promise.all(
    models.map(async (model) => {
      const ask = makeAsk(model, config, run.settings.prompt, schema)
      const queue = run.photos
        .filter((id) => !done.has(`${model.name}/${id}`))
        .flatMap((id) => byId.get(id) ?? [])
      const gap = model.max_per_minute ? 60_000 / model.max_per_minute : 0
      let nextStart = 0
      const worker = async (): Promise<void> => {
        for (let photo = queue.shift(); photo; photo = queue.shift()) {
          if (gap) {
            const start = Math.max(Date.now(), nextStart)
            nextStart = start + gap
            await setTimeout(start - Date.now(), undefined, { signal }).catch(() => {})
          }
          if (signal.aborted || overBudget() || fatal) return
          const result = await one(ask, model.name, photo)
          if (signal.aborted && result.status === 'error') return
          spent += result.usd
          await appendFile(resultsFile(run.id), JSON.stringify(result) + '\n')
          onResult(result)
        }
      }
      await Promise.all(Array.from({ length: config.parallel_per_model }, worker))
    }),
  )
  if (fatal) {
    await saveRun({ ...run, status: 'interrupted' })
    throw new Error(`Stopped: ${fatal}`)
  }
  const status = signal.aborted ? 'stopped' : overBudget() ? 'spend_limit' : 'finished'
  const finished: Run = { ...run, status }
  await saveRun(finished)
  return finished
}
