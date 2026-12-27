import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { UserSearchQuerySchema, PaginationQuerySchema, type UserProfileResponse } from '@omb/shared'
import {
  findUserBySlug,
  getActivity,
  getFeed,
  getHourly,
  getMonthly,
  getUserStats,
  searchUsers,
} from '../db/queries.js'
import type { IdentityHasher } from '../lib/identity.js'

export const userRoutes: FastifyPluginAsync<{ pool: pg.Pool; identity: IdentityHasher }> = async (
  app,
  { pool, identity },
) => {
  /** Serves a route under one user, answering 404 when the slug matches nobody. */
  function getForUser(
    path: string,
    handler: (user: UserProfileResponse, request: FastifyRequest, reply: FastifyReply) => unknown,
  ) {
    app.get(`/v1/users/:userId${path}`, async (request, reply) => {
      const { userId } = request.params as { userId: string }
      const user = await findUserBySlug(pool, userId)
      if (!user) return reply.status(404).send({ error: 'User not found' })
      return handler(user, request, reply)
    })
  }

  app.get('/v1/users/search', async (request, reply) => {
    const parse = UserSearchQuerySchema.safeParse(request.query)
    if (!parse.success) return reply.status(400).send({ error: 'Invalid query' })
    const { q, limit } = parse.data
    return { results: await searchUsers(pool, identity, q, limit) }
  })

  getForUser('', (user) => user)

  getForUser('/stats', async (user) => ({
    userId: user.id,
    ...(await getUserStats(pool, user.id)),
  }))

  getForUser('/feed', async (user, request, reply) => {
    const parse = PaginationQuerySchema.safeParse(request.query)
    if (!parse.success) return reply.status(400).send({ error: 'Invalid query params' })
    const { limit, offset } = parse.data

    return { ...(await getFeed(pool, { userId: user.id }, limit, offset)), limit, offset }
  })

  getForUser('/activity', async (user) => ({
    days: await getActivity(pool, { userId: user.id }, 182),
  }))

  getForUser('/hourly', async (user) => ({ hours: await getHourly(pool, { userId: user.id }) }))

  getForUser('/monthly', async (user) => ({ months: await getMonthly(pool, { userId: user.id }) }))
}
