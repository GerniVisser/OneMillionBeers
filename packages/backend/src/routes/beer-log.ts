import type { FastifyPluginAsync } from 'fastify'
import type pg from 'pg'
import { BeerLogRequestSchema, BeerLogReactionRequestSchema } from '@omb/shared'
import {
  findOrCreateGroup,
  upsertUser,
  insertBeerLog,
  revokeBeerLog,
  countBeers,
  findBeerLogIdByMessage,
  upsertBeerLogReaction,
  getReactionSummary,
} from '../db/queries.js'
import type { IdentityHasher } from '../lib/identity.js'
import { extractCountryCode } from '../lib/phone.js'
import { broadcast, countEvent } from '../lib/sse.js'
import { requireInternalToken } from '../lib/internal-auth.js'

export const beerLogRoutes: FastifyPluginAsync<{
  pool: pg.Pool
  internalToken: string
  identity: IdentityHasher
}> = async (app, { pool, internalToken, identity }) => {
  app.addHook('onRequest', requireInternalToken(internalToken))

  app.post('/v1/internal/beer-log', { config: { rateLimit: false } }, async (request, reply) => {
    const parse = BeerLogRequestSchema.safeParse(request.body)
    if (!parse.success) {
      return reply.status(400).send({ error: 'Invalid request', issues: parse.error.issues })
    }

    const { groupName, senderId, timestamp, photoUrl, pushName, sourceMessageId, photoHash } =
      parse.data

    const sourceGroupId = identity.hash(parse.data.sourceGroupId)
    const identityHash = identity.hash(senderId)
    const countryCode = extractCountryCode(senderId)
    const [userId, groupId] = await Promise.all([
      upsertUser(pool, { identityHash, pushName: pushName ?? null, countryCode }),
      findOrCreateGroup(pool, sourceGroupId, groupName),
    ])

    const outcome = await insertBeerLog(pool, {
      userId,
      groupId,
      sourceGroupId,
      photoUrl,
      loggedAt: timestamp,
      sourceMessageId,
      photoHash,
    })

    if (outcome === 'created') {
      broadcast(await countEvent(pool))
    }

    return reply.status(201).send({ ok: true, outcome })
  })

  app.post(
    '/v1/internal/beer-log/reaction',
    { config: { rateLimit: false } },
    async (request, reply) => {
      const parse = BeerLogReactionRequestSchema.safeParse(request.body)
      if (!parse.success) {
        return reply.status(400).send({ error: 'Invalid request', issues: parse.error.issues })
      }

      const { sourceMessageId, reactorId, emoji, timestamp } = parse.data
      const sourceGroupId = identity.hash(parse.data.sourceGroupId)

      // Checked before the user upsert so a reaction to a text message creates no user.
      const beerLogId = await findBeerLogIdByMessage(pool, sourceGroupId, sourceMessageId)
      if (!beerLogId) return reply.status(200).send({ ok: true, outcome: 'not-a-beer' })

      const userId = await upsertUser(pool, {
        identityHash: identity.hash(reactorId),
        pushName: null,
        countryCode: extractCountryCode(reactorId),
      })

      const outcome = await upsertBeerLogReaction(pool, {
        beerLogId,
        userId,
        emoji,
        reactedAt: timestamp,
      })
      if (outcome === 'stored') {
        broadcast({
          type: 'reactions',
          id: beerLogId,
          reactions: await getReactionSummary(pool, beerLogId),
        })
      }
      return reply.status(200).send({ ok: true, outcome })
    },
  )

  app.delete(
    '/v1/internal/beer-log/by-message/:sourceMessageId',
    { config: { rateLimit: false } },
    async (request, reply) => {
      const { sourceMessageId } = request.params as { sourceMessageId: string }
      const { sourceGroupId } = request.query as { sourceGroupId?: string }
      if (!sourceGroupId) {
        return reply.status(400).send({ ok: false, error: 'sourceGroupId is required' })
      }

      const deleted = await revokeBeerLog(pool, identity.hash(sourceGroupId), sourceMessageId)
      if (deleted) {
        const count = await countBeers(pool, 'all')
        broadcast({ type: 'remove', id: deleted.id, count })
      }

      // 200 even when no row matched: the revocation itself was recorded.
      return reply
        .status(200)
        .send({ ok: true, ...(deleted ? { photoUrl: deleted.photoUrl } : {}) })
    },
  )
}
