import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { DATA, ROOT, readJson, readPhotos, readSettings, type Config } from './files.js'
import { loadPhoto } from './photos.js'
import { missingKey } from './providers.js'
import { listRuns, readResults, readRun } from './runs.js'
import type { Truth } from './score.js'

/** Your corrected labels. Kept with the photo list, so they can be committed and shared. */
export const LABELS = join(ROOT, 'bench', 'labels.json')
export const BEST = join(DATA, 'review.json')

export interface Review {
  truth: Record<string, Truth>
  checked: Record<string, true>
  best: Record<string, string>
}

async function readReview(): Promise<Review> {
  // Labels used to be saved next to the "best answer" picks, so read them from there as well.
  const saved = await readJson<Partial<Review>>(BEST, {})
  const labels = await readJson<Partial<Review>>(LABELS, {})
  return {
    truth: labels.truth ?? saved.truth ?? {},
    checked: labels.checked ?? {},
    best: saved.best ?? {},
  }
}

export async function renderPage(embedded: unknown = null): Promise<string> {
  const [html, score] = await Promise.all([
    readFile(join(ROOT, 'src', 'page.html'), 'utf8'),
    readFile(join(ROOT, 'src', 'score.js'), 'utf8'),
  ])
  // Model answers go inside a <script>, so "<" must not be able to close it.
  const data = JSON.stringify(embedded).replace(/</g, '\\u003c')
  const parts = {
    '// @score': score.replace(/^export /gm, ''),
    '<!-- @embedded-run -->': `<script>window.EMBEDDED_RUN = ${data}</script>`,
  }
  return Object.entries(parts).reduce((page, [marker, content]) => {
    if (!page.includes(marker)) throw new Error(`page.html has lost its "${marker}" marker`)
    return page.replace(marker, () => content)
  }, html)
}

export async function pageState(): Promise<Record<string, unknown>> {
  const [settings, photos, runs, review] = await Promise.all([
    readSettings(),
    readPhotos(),
    listRuns(),
    readReview(),
  ])
  let missing: string[] = []
  try {
    const { models } = JSON.parse(settings.config) as Config
    missing = [...new Set(models.map(missingKey).filter((k) => k !== null))]
  } catch {
    // The page shows the broken config so that it can be fixed there.
  }
  return { settings, photos, runs, review, missing }
}

/** One self-contained HTML file: a run, its answers and small copies of its photos. */
export async function exportPage(runId: string): Promise<string> {
  const run = await readRun(runId)
  if (!run) throw new Error(`No run called ${runId}`)
  const state = await pageState()
  const px = (JSON.parse(run.settings.config) as Config).image_px
  const wanted = new Set(run.photos)
  const thumbs: Record<string, string> = {}
  for (const photo of await readPhotos()) {
    if (!wanted.has(photo.id)) continue
    const small = await sharp(await loadPhoto(photo, px))
      .resize({ width: 360, height: 360, fit: 'inside' })
      .webp({ quality: 55 })
      .toBuffer()
    thumbs[photo.id] = `data:image/webp;base64,${small.toString('base64')}`
  }
  return renderPage({
    ...state,
    runs: [run],
    missing: [],
    results: await readResults(runId),
    thumbs,
  })
}
