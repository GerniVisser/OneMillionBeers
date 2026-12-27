import type pg from 'pg'
import { withTransaction, type Queryable } from './client.js'
import type { IdentityHasher } from '../lib/identity.js'

const HASHED = '^[0-9a-f]{64}$'

/**
 * Converts rows written before ids were keyed, and erases stored phone numbers.
 *
 * Runs at startup, not as a migration: the key must stay out of the database, and the
 * previous version keeps writing old-style rows until its container stops. Does nothing
 * once every row is converted.
 */
export async function secureStoredIdentities(
  pool: pg.Pool,
  identity: IdentityHasher,
): Promise<{ users: number; groups: number }> {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('secure-identities', 0))`)
    const users = await secureUsers(client, identity)
    const groups = await secureGroups(client, identity)
    await secureRevocations(client, identity)
    // Ids in WAHA's long form embed chat and participant. Nothing looks them up any more:
    // redeliveries and revokes carry the bare id.
    await client.query(
      `UPDATE beer_logs SET source_message_id = NULL
        WHERE source_message_id ~ '@(c\\.us|s\\.whatsapp\\.net|g\\.us)'`,
    )
    return { users, groups }
  })
}

async function secureUsers(client: Queryable, identity: IdentityHasher): Promise<number> {
  await client.query(`UPDATE users SET phone_number = NULL WHERE phone_number IS NOT NULL`)

  const { rows } = await client.query<{ id: string; identityHash: string }>(
    `SELECT id, identity_hash AS "identityHash" FROM users WHERE NOT identity_keyed`,
  )
  if (rows.length === 0) return 0
  const ids = rows.map((r) => r.id)
  const hashes = rows.map((r) => identity.fromLegacyHash(r.identityHash))

  // Only after a rollback: the old version did not recognise the keyed row and made a second.
  const { rows: duplicates } = await client.query<{ id: string; keptId: string }>(
    `SELECT t.id, u.id AS "keptId"
       FROM unnest($1::uuid[], $2::text[]) AS t(id, hash)
       JOIN users u ON u.identity_hash = t.hash`,
    [ids, hashes],
  )
  for (const { id, keptId } of duplicates) {
    await client.query(`UPDATE beer_logs SET user_id = $2 WHERE user_id = $1`, [id, keptId])
    await client.query(
      `INSERT INTO beer_log_reactions (beer_log_id, user_id, emoji, reacted_at)
       SELECT beer_log_id, $2, emoji, reacted_at FROM beer_log_reactions WHERE user_id = $1
       ON CONFLICT (beer_log_id, user_id) DO UPDATE SET
         emoji      = EXCLUDED.emoji,
         reacted_at = EXCLUDED.reacted_at
       WHERE beer_log_reactions.reacted_at <= EXCLUDED.reacted_at`,
      [id, keptId],
    )
    await client.query(`DELETE FROM beer_log_reactions WHERE user_id = $1`, [id])
    await client.query(`DELETE FROM users WHERE id = $1`, [id])
  }

  // A user who joined while the name pool was empty has the start of the hash as a public slug.
  await client.query(
    `UPDATE users u
        SET slug = CASE WHEN u.slug = left(u.identity_hash, 16) THEN left(t.hash, 16) ELSE u.slug END,
            identity_hash = t.hash,
            identity_keyed = TRUE
       FROM unnest($1::uuid[], $2::text[]) AS t(id, hash)
      WHERE u.id = t.id`,
    [ids, hashes],
  )
  return rows.length
}

async function secureGroups(client: Queryable, identity: IdentityHasher): Promise<number> {
  const { rows } = await client.query<{ id: string; sourceGroupId: string }>(
    `SELECT id, source_group_id AS "sourceGroupId" FROM groups WHERE source_group_id !~ $1`,
    [HASHED],
  )
  if (rows.length === 0) return 0
  const ids = rows.map((r) => r.id)
  const hashes = rows.map((r) => identity.hash(r.sourceGroupId))

  // Only after a rollback, as for users.
  const { rows: duplicates } = await client.query<{ id: string; keptId: string }>(
    `SELECT t.id, g.id AS "keptId"
       FROM unnest($1::uuid[], $2::text[]) AS t(id, hash)
       JOIN groups g ON g.source_group_id = t.hash`,
    [ids, hashes],
  )
  for (const { id, keptId } of duplicates) {
    await client.query(
      `DELETE FROM beer_logs d USING beer_logs k
        WHERE d.group_id = $1 AND k.group_id = $2 AND d.source_message_id = k.source_message_id`,
      [id, keptId],
    )
    await client.query(`UPDATE beer_logs SET group_id = $2 WHERE group_id = $1`, [id, keptId])
    await client.query(`DELETE FROM groups WHERE id = $1`, [id])
  }

  // A group logged before its first sync is publicly named after its raw id. The next sync
  // restores the name, but never the slug.
  await client.query(
    `UPDATE groups g
        SET name = CASE WHEN g.name LIKE '%@g.us' THEN 'WhatsApp group' ELSE g.name END,
            slug = CASE WHEN g.slug ~ '^(wa-)?[0-9]{7,15}-[0-9]{9,11}-g-us'
                        THEN 'whatsapp-group-' || left(t.hash, 12) ELSE g.slug END,
            source_group_id = t.hash
       FROM unnest($1::uuid[], $2::text[]) AS t(id, hash)
      WHERE g.id = t.id`,
    [ids, hashes],
  )
  return rows.length
}

async function secureRevocations(client: Queryable, identity: IdentityHasher): Promise<void> {
  const { rows } = await client.query<{ sourceGroupId: string }>(
    `SELECT DISTINCT source_group_id AS "sourceGroupId"
       FROM beer_log_revocations WHERE source_group_id !~ $1`,
    [HASHED],
  )
  for (const { sourceGroupId } of rows) {
    await client.query(
      `INSERT INTO beer_log_revocations (source_group_id, source_message_id, revoked_at)
       SELECT $2, source_message_id, revoked_at
         FROM beer_log_revocations WHERE source_group_id = $1
       ON CONFLICT (source_group_id, source_message_id) DO NOTHING`,
      [sourceGroupId, identity.hash(sourceGroupId)],
    )
    await client.query(`DELETE FROM beer_log_revocations WHERE source_group_id = $1`, [
      sourceGroupId,
    ])
  }
}
