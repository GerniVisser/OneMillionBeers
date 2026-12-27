import { createHash } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { buildApp } from '../../app.js'
import { secureStoredIdentities } from '../../db/secure-identities.js'
import {
  startDb,
  stopDb,
  clearTables,
  internalHeaders,
  testIdentity,
  INTERNAL_TEST_TOKEN,
} from '../helpers.js'

let pool: pg.Pool
let app: FastifyInstance

beforeAll(async () => {
  pool = await startDb()
  app = await buildApp(pool, 'silent', 'test', INTERNAL_TEST_TOKEN)
  await app.ready()
}, 60000)

afterAll(async () => {
  await app.close()
  await stopDb()
})

beforeEach(async () => {
  await clearTables(pool)
})

const SENDER = 'wa:27831234567'
const GROUP = 'wa:27829998888-1612345678@g.us'
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

// Rows exactly as the version before keyed hashing wrote them.
async function legacyUser(senderId = SENDER, slug: string | null = null): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO users (identity_hash, phone_number, slug) VALUES ($1, $2, $3) RETURNING id`,
    [sha256(senderId), senderId.slice(3), slug],
  )
  return rows[0].id
}

async function legacyGroup(name = 'Beer Crew', slug = 'beer-crew'): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO groups (source_group_id, name, slug) VALUES ($1, $2, $3) RETURNING id`,
    [GROUP, name, slug],
  )
  return rows[0].id
}

async function legacyBeer(userId: string, groupId: string, messageId: string): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO beer_logs (user_id, group_id, photo_url, logged_at, source_message_id)
     VALUES ($1, $2, 'https://example.com/b.jpg', now(), $3) RETURNING id`,
    [userId, groupId, messageId],
  )
  return rows[0].id
}

const postBeer = (sourceMessageId: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/internal/beer-log',
    headers: internalHeaders,
    payload: {
      sourceGroupId: GROUP,
      groupName: 'WhatsApp group',
      senderId: SENDER,
      timestamp: '2024-06-01T12:00:00.000Z',
      photoUrl: 'https://example.com/beer.jpg',
      sourceMessageId,
    },
  })

const count = async (table: string) =>
  (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n

describe('secureStoredIdentities', () => {
  it('erases phone numbers and keeps the user findable by phone', async () => {
    const id = await legacyUser()
    expect(await secureStoredIdentities(pool, testIdentity)).toEqual({ users: 1, groups: 0 })

    const { rows } = await pool.query('SELECT * FROM users')
    expect(JSON.stringify(rows)).not.toContain('27831234567')
    expect(rows[0].identity_hash).toBe(testIdentity.hash(SENDER))

    const res = await app.inject({
      method: 'GET',
      url: '/v1/users/search?q=' + encodeURIComponent('+27 83 123 4567'),
    })
    expect(res.json().results.map((u: { id: string }) => u.id)).toEqual([id])
  })

  it('credits later beers to the same user and group, and still dedups and revokes', async () => {
    await legacyBeer(await legacyUser(), await legacyGroup(), 'OLD')
    await secureStoredIdentities(pool, testIdentity)

    expect((await postBeer('NEW')).json().outcome).toBe('created')
    expect((await postBeer('OLD')).json().outcome).toBe('duplicate')
    expect([await count('users'), await count('groups'), await count('beer_logs')]).toEqual([
      1, 1, 2,
    ])

    await app.inject({
      method: 'DELETE',
      url: `/v1/internal/beer-log/by-message/OLD?sourceGroupId=${encodeURIComponent(GROUP)}`,
      headers: internalHeaders,
    })
    expect(await count('beer_logs')).toBe(1)
  })

  it('replaces public slugs and names derived from a phone number, and keeps the others', async () => {
    await legacyUser(SENDER, sha256(SENDER).slice(0, 16))
    await legacyUser('wa:27830000000', 'golden-lager')
    await legacyGroup('27829998888-1612345678@g.us', '27829998888-1612345678-g-us')
    await secureStoredIdentities(pool, testIdentity)

    const { rows: users } = await pool.query('SELECT slug FROM users')
    expect(users.map((u) => u.slug).sort()).toEqual(
      ['golden-lager', testIdentity.hash(SENDER).slice(0, 16)].sort(),
    )
    const { rows: groups } = await pool.query('SELECT * FROM groups')
    expect(groups[0].name).toBe('WhatsApp group')
    expect(JSON.stringify(groups)).not.toContain('27829998888')
  })

  it('keeps refusing a message revoked before the conversion', async () => {
    await pool.query(
      `INSERT INTO beer_log_revocations (source_group_id, source_message_id) VALUES ($1, 'GONE')`,
      [GROUP],
    )
    await secureStoredIdentities(pool, testIdentity)
    expect((await postBeer('GONE')).json().outcome).toBe('revoked')
    expect(await count('beer_log_revocations')).toBe(1)
  })

  it('clears message ids that embed a participant', async () => {
    await legacyBeer(await legacyUser(), await legacyGroup(), 'false_1@g.us_A_27831234567@c.us')
    await secureStoredIdentities(pool, testIdentity)
    const { rows } = await pool.query('SELECT source_message_id FROM beer_logs')
    expect(rows).toEqual([{ source_message_id: null }])
  })

  it('changes nothing on the second run', async () => {
    await legacyBeer(await legacyUser(), await legacyGroup(), 'OLD')
    await secureStoredIdentities(pool, testIdentity)
    const before = (await pool.query('SELECT * FROM users')).rows
    expect(await secureStoredIdentities(pool, testIdentity)).toEqual({ users: 0, groups: 0 })
    expect((await pool.query('SELECT * FROM users')).rows).toEqual(before)
  })

  it('merges the duplicates a rollback leaves behind', async () => {
    await postBeer('NEW')
    const { rows: kept } = await pool.query('SELECT id FROM users')
    // The previous version runs again: it knows neither row, and logs one repeat and one new beer.
    const userId = await legacyUser()
    const groupId = await legacyGroup()
    await legacyBeer(userId, groupId, 'NEW')
    const beerId = await legacyBeer(userId, groupId, 'DURING-ROLLBACK')
    await pool.query(
      `INSERT INTO beer_log_reactions (beer_log_id, user_id, emoji, reacted_at)
       VALUES ($1, $2, '🍻', now())`,
      [beerId, userId],
    )

    await secureStoredIdentities(pool, testIdentity)

    expect((await pool.query('SELECT id FROM users')).rows).toEqual(kept)
    expect([await count('groups'), await count('beer_logs')]).toEqual([1, 2])
    expect((await pool.query('SELECT user_id FROM beer_log_reactions')).rows).toEqual([
      { user_id: kept[0].id },
    ])
  })
})
