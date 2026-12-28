import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import sharp from 'sharp'
import { readPhotos, writeJson, writeSettings, type Config, type Settings } from './files.js'
import { BEST, LABELS, pageState, renderPage, type Review } from './page.js'
import { loadPhoto, original } from './photos.js'
import {
  createRun,
  executeRun,
  parseSettings,
  readResults,
  readRun,
  saveRun,
  type Run,
} from './runs.js'

async function readBody<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString()) as T
}

export function startServer(port: number): void {
  let active: { id: string; stop: AbortController; error?: string } | null = null
  let lastError: string | null = null

  const start = async (run: Run): Promise<void> => {
    const stop = new AbortController()
    active = { id: run.id, stop }
    lastError = null
    try {
      await executeRun(run, await readPhotos(), stop.signal)
    } catch (err) {
      lastError = (err as Error).message
      await saveRun({ ...run, status: 'interrupted' })
    } finally {
      active = null
    }
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const json = (value: unknown, status = 200): void => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    }
    // A run spends money, so other websites open in the same browser must not be able to start one.
    const allowed = [`localhost:${port}`, `127.0.0.1:${port}`]
    const origin = request.headers.origin
    if (
      !allowed.includes(request.headers.host ?? '') ||
      (origin && !allowed.includes(origin.replace('http://', '')))
    ) {
      return json({ error: 'Open this page on localhost' }, 403)
    }

    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    const route = `${request.method} ${path}`
    const [, kind, id, action] = path.replace(/^\/api/, '').split('/')

    if (route === 'GET /') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(await renderPage())
    } else if (route === 'GET /api/state') {
      json(await pageState())
    } else if (route === 'PUT /api/settings') {
      const settings = await readBody<Settings>(request)
      parseSettings(settings)
      await writeSettings(settings)
      json({ ok: true })
    } else if (route === 'PUT /api/review') {
      const { truth, checked, best } = await readBody<Review>(request)
      await writeJson(LABELS, { truth, checked })
      await writeJson(BEST, { best })
      json({ ok: true })
    } else if (route === 'POST /api/runs') {
      if (active) return json({ error: 'A run is already going' }, 409)
      const body = await readBody<{ settings: Settings; models: string[]; photos: string[] }>(
        request,
      )
      const photos = (await readPhotos()).filter((p) => body.photos.includes(p.id))
      const run = await createRun(body.settings, photos, body.models)
      void start(run)
      json(run)
    } else if (kind === 'runs' && id) {
      const run = await readRun(id)
      if (!run) return json({ error: 'No such run' }, 404)
      if (request.method === 'POST' && action === 'stop') {
        if (active?.id === id) active.stop.abort()
        return json({ ok: true })
      }
      if (request.method === 'POST' && action === 'retry') {
        if (active) return json({ error: 'A run is already going' }, 409)
        void start(run)
        return json(run)
      }
      const going = active?.id === id
      const status = run.status === 'running' && !going ? 'interrupted' : run.status
      json({ run: { ...run, status }, results: await readResults(id), error: lastError })
    } else if (kind === 'originals' && id) {
      const photo = (await readPhotos()).find((p) => p.id === id)
      if (!photo) return json({ error: 'No such photo' }, 404)
      const file = await original(photo)
      const { format } = await sharp(file).metadata()
      response.writeHead(200, {
        'content-type': `image/${format}`,
        'cache-control': 'max-age=86400',
      })
      response.end(file)
    } else if (kind === 'photos' && id) {
      const photo = (await readPhotos()).find((p) => p.id === id)
      if (!photo) return json({ error: 'No such photo' }, 404)
      const config = JSON.parse(((await pageState()).settings as Settings).config) as Config
      const jpeg = await loadPhoto(photo, config.image_px)
      response.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'max-age=86400' })
      response.end(jpeg)
    } else {
      json({ error: 'Not found' }, 404)
    }
  }

  createServer((request, response) => {
    handle(request, response).catch((err: Error) => {
      if (!response.headersSent) response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: err.message }))
    })
  }).listen(port, '127.0.0.1', () => {
    console.log(`Photo benchmark: http://localhost:${port}`)
  })
}
