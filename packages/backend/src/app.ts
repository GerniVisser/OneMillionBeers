import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import type pg from 'pg'
import { beerLogRoutes } from './routes/beer-log.js'
import { groupRoutes } from './routes/groups.js'
import { groupSyncRoutes } from './routes/group-sync.js'
import { userRoutes } from './routes/users.js'
import { globalRoutes } from './routes/global.js'
import { createIdentityHasher } from './lib/identity.js'
import { loggableUrl } from './lib/loggable-url.js'

export async function buildApp(
  pool: pg.Pool,
  logLevel = 'info',
  nodeEnv = process.env.NODE_ENV ?? 'development',
  internalToken = process.env.INTERNAL_API_TOKEN ?? '',
  identityHashKey = process.env.IDENTITY_HASH_KEY ?? '',
): Promise<FastifyInstance> {
  const identity = createIdentityHasher(identityHashKey)
  const app = Fastify({
    logger: {
      level: logLevel,
      serializers: {
        req: (req) => ({
          method: req.method,
          url: loggableUrl(req.url),
          host: req.host,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort,
        }),
      },
    },
    // Trust one hop: nginx, or the frontend server passing on the header nginx gave it. The
    // rate limiter keys on this address. Fastify ignores a plain hop count, so this is a function.
    trustProxy: (_address, hop) => hop === 0,
  })

  await app.register(cors)

  await app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
  })

  if (nodeEnv !== 'production') {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'OneMillionBeers API',
          description: 'Public API for the OneMillionBeers platform',
          version: '1.0.0',
        },
        tags: [
          { name: 'internal', description: 'Collector → Backend ingestion' },
          { name: 'groups', description: 'WhatsApp group endpoints' },
          { name: 'users', description: 'User endpoints' },
          { name: 'global', description: 'Global aggregates and live stream' },
        ],
      },
    })

    await app.register(swaggerUi, {
      routePrefix: '/docs',
      uiConfig: { docExpansion: 'list' },
    })
  }

  app.get('/health', async () => ({ status: 'ok' }))

  await app.register(beerLogRoutes, { pool, internalToken, identity })
  await app.register(groupSyncRoutes, { pool, internalToken, identity })
  await app.register(groupRoutes, { pool })
  await app.register(userRoutes, { pool, identity })
  await app.register(globalRoutes, { pool })

  return app
}
