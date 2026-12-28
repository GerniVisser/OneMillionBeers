import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Rules, Truth } from './score.js'

export const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const DATA = join(ROOT, 'data')
const EXTRA = join(DATA, 'extra')

export interface ModelConfig {
  name: string
  /** Leave out for models that only run through OpenRouter. */
  direct?: { via: 'anthropic' | 'openai' | 'dashscope'; model: string }
  openrouter: string
  /** Overrides openrouter_routing for this model only. */
  openrouter_routing?: Record<string, unknown>
  /** Set this when the supplier caps new accounts. */
  max_per_minute?: number
  thinking: 'off' | 'low' | 'medium' | 'high'
  usd_per_million: { in: number; out: number }
}

export interface Config {
  max_usd_per_run: number
  image_px: number
  max_output_tokens: number
  parallel_per_model: number
  photos_per_month: number
  models: ModelConfig[]
  rules: Rules
  openrouter_routing: Record<string, unknown>
}

export interface Photo {
  id: string
  key: string
  group: string
  truth: Truth
  /** Why the label is uncertain or easy to get wrong. */
  note?: string
  /** Emoji reactions in WhatsApp. Only set on photos chosen to test the scores. */
  reactions?: number
  /** How to turn a real beer photo into a test image that should be held. */
  make?: { crop?: [number, number, number, number]; meme?: [string, string]; screenshot?: string }
}

export interface Settings {
  prompt: string
  schema: string
  config: string
}

const FILES: Record<keyof Settings, string> = {
  prompt: 'prompt.txt',
  schema: 'schema.json',
  config: 'config.json',
}

export async function readSettings(): Promise<Settings> {
  const read = (name: string): Promise<string> => readFile(join(ROOT, 'bench', name), 'utf8')
  const [prompt, schema, config] = await Promise.all([
    read(FILES.prompt),
    read(FILES.schema),
    read(FILES.config),
  ])
  return { prompt, schema, config }
}

export async function writeSettings(settings: Settings): Promise<void> {
  for (const key of Object.keys(FILES) as (keyof Settings)[]) {
    await writeFile(join(ROOT, 'bench', FILES[key]), settings[key])
  }
}

/** The fixed list, plus any images dropped into data/extra/beer or data/extra/not_beer. */
export async function readPhotos(): Promise<Photo[]> {
  const listed = JSON.parse(await readFile(join(ROOT, 'bench', 'photos.json'), 'utf8')) as Photo[]
  const extra: Photo[] = []
  for (const truth of ['beer', 'not_beer'] as const) {
    const names = await readdir(join(EXTRA, truth)).catch(() => [])
    for (const name of names.filter((n) => /\.(jpe?g|png|webp)$/i.test(n)).sort()) {
      const id = `extra-${truth}-${name.replace(/\W+/g, '_')}`
      extra.push({ id, key: join(EXTRA, truth, name), group: 'my_own', truth })
    }
  }
  return [...extra, ...listed]
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw err
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  // The page polls these files during a run, so it must never read a half-written one.
  const partial = `${path}.${randomUUID()}`
  await writeFile(partial, JSON.stringify(value, null, 2))
  await rename(partial, path)
}
