import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { PaginationQuerySchema, GroupSearchQuerySchema } from '@omb/shared'
import {
  countBeers,
  countDrinkers,
  findGroupBySlug,
  getActivity,
  getFeed,
  getGroupInviteCode,
  getHourly,
  getLeaderboard,
  getMonthly,
  getStats,
  listGroups,
} from '../db/queries.js'

type VisibleGroup = NonNullable<Awaited<ReturnType<typeof findGroupBySlug>>>

export const groupRoutes: FastifyPluginAsync<{ pool: pg.Pool }> = async (app, { pool }) => {
  /** Serves a route under one group, answering 404 when the slug matches no visible group. */
  function getForGroup(
    path: string,
    handler: (group: VisibleGroup, request: FastifyRequest, reply: FastifyReply) => unknown,
  ) {
    app.get(`/v1/groups/:groupId${path}`, async (request, reply) => {
      const { groupId } = request.params as { groupId: string }
      const group = await findGroupBySlug(pool, groupId)
      if (!group) return reply.status(404).send({ error: 'Group not found' })
      return handler(group, request, reply)
    })
  }

  app.get('/v1/groups', async (request, reply) => {
    const parse = GroupSearchQuerySchema.safeParse(request.query)
    if (!parse.success) return reply.status(400).send({ error: 'Invalid query params' })
    const { limit, offset, search } = parse.data
    return { ...(await listGroups(pool, limit, offset, search)), limit, offset }
  })

  app.get('/v1/groups/:groupId/invite-code', async (request, reply) => {
    const { groupId } = request.params as { groupId: string }
    const inviteCode = await getGroupInviteCode(pool, groupId)
    if (!inviteCode) return reply.status(404).send({ error: 'Invite link not available' })
    return { inviteUrl: `https://chat.whatsapp.com/${inviteCode}` }
  })

  getForGroup('', async (group) => ({
    ...group,
    totalBeers: await countBeers(pool, { groupId: group.id }),
  }))

  getForGroup('/feed', async (group, request, reply) => {
    const parse = PaginationQuerySchema.safeParse(request.query)
    if (!parse.success) return reply.status(400).send({ error: 'Invalid query params' })
    const { limit, offset } = parse.data

    return { ...(await getFeed(pool, { groupId: group.id }, limit, offset)), limit, offset }
  })

  getForGroup('/leaderboard', async (group, request, reply) => {
    const parse = PaginationQuerySchema.safeParse(request.query)
    if (!parse.success) return reply.status(400).send({ error: 'Invalid query params' })
    const { limit, offset } = parse.data

    const scope = { groupId: group.id }
    const total = await countDrinkers(pool, scope)
    return { items: await getLeaderboard(pool, scope, limit, offset), total, limit, offset }
  })

  getForGroup('/stats', async (group) => {
    const stats = await getStats(pool, { groupId: group.id })
    // Always 1 here, so it is left out of the response.
    return { ...stats, activeGroupCount: undefined }
  })

  getForGroup('/activity', async (group) => ({
    days: await getActivity(pool, { groupId: group.id }, 182),
  }))

  getForGroup('/hourly', async (group) => ({
    hours: await getHourly(pool, { groupId: group.id }),
  }))

  getForGroup('/monthly', async (group) => ({
    months: await getMonthly(pool, { groupId: group.id }),
  }))
}
