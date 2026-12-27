import type { FastifyPluginAsync } from 'fastify'
import type pg from 'pg'
import { PaginationQuerySchema } from '@omb/shared'
import {
  countBeers,
  getActivity,
  getBeerOfTheWeek,
  getCountries,
  getFeed,
  getHourly,
  getLeaderboard,
  getMonthly,
  getStats,
  getTopGroups,
} from '../db/queries.js'
import { countEvent, sendEvent, subscribe } from '../lib/sse.js'

export const globalRoutes: FastifyPluginAsync<{ pool: pg.Pool }> = async (app, { pool }) => {
  app.get('/v1/global/count', async () => ({ count: await countBeers(pool, 'all') }))

  app.get('/v1/global/feed', async (request, reply) => {
    const parse = PaginationQuerySchema.safeParse(request.query)
    if (!parse.success) return reply.status(400).send({ error: 'Invalid query params' })
    const { limit, offset } = parse.data

    return { ...(await getFeed(pool, 'all', limit, offset)), limit, offset }
  })

  app.get('/v1/global/beer-of-the-week', async () => ({ beer: await getBeerOfTheWeek(pool) }))

  app.get('/v1/global/highlights', async () => ({ topGroups: await getTopGroups(pool) }))

  app.get('/v1/global/leaderboard', async () => ({
    entries: await getLeaderboard(pool, 'all', 10, 0),
  }))

  app.get('/v1/global/stats', async () => getStats(pool, 'all'))

  app.get('/v1/global/activity', async () => ({ days: await getActivity(pool, 'all', 365) }))

  app.get('/v1/global/hourly', async () => ({ hours: await getHourly(pool, 'all') }))

  app.get('/v1/global/monthly', async () => ({ months: await getMonthly(pool, 'all') }))

  app.get('/v1/global/countries', async () => getCountries(pool))

  app.get(
    '/v1/global/stream',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      sendEvent(reply, await countEvent(pool))

      // Holds the response open until the client goes away.
      const unsubscribe = subscribe(reply)
      await new Promise<void>((resolve) => request.raw.on('close', resolve))
      unsubscribe()
    },
  )
}
