import type { FastifyPluginAsync } from 'fastify'
import type pg from 'pg'
import { GroupSyncRequestSchema } from '@omb/shared'
import { upsertGroup } from '../db/queries.js'
import type { IdentityHasher } from '../lib/identity.js'
import { requireInternalToken } from '../lib/internal-auth.js'

export const groupSyncRoutes: FastifyPluginAsync<{
  pool: pg.Pool
  internalToken: string
  identity: IdentityHasher
}> = async (app, { pool, internalToken, identity }) => {
  app.addHook('onRequest', requireInternalToken(internalToken))

  app.put(
    '/v1/internal/groups/:sourceGroupId',
    { config: { rateLimit: false } },
    async (request, reply) => {
      const { sourceGroupId } = request.params as { sourceGroupId: string }
      const parse = GroupSyncRequestSchema.safeParse(request.body)
      if (!parse.success) {
        return reply.status(400).send({ error: 'Invalid request', issues: parse.error.issues })
      }

      const { name, avatarUrl, inviteCode } = parse.data
      await upsertGroup(pool, identity.hash(sourceGroupId), name, avatarUrl, inviteCode)
      return reply.status(204).send()
    },
  )
}
