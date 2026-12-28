import type pg from 'pg'
import { withTransaction, type Queryable } from './client.js'
import { normalisePhoneForSearch } from '../lib/phone.js'
import type { IdentityHasher } from '../lib/identity.js'
import type {
  GroupListItem,
  GroupProfileResponse,
  UserProfileResponse,
  UserSummary,
  BeerLogOutcome,
  BeerLogReactionOutcome,
  FeedItem,
  ReactionSummary,
  LeaderboardEntry,
  UserStatsResponse,
  GlobalStatsResponse,
  ActivityDay,
  HourBucket,
  MonthBucket,
  CountryStat,
  TopGroup,
  SseEvent,
} from '@omb/shared'

// ─── Scope ───────────────────────────────────────────────────────────────────

/** Whose beers a query covers. Beers in a disabled group never count. */
export type BeerScope = 'all' | { groupId: string } | { userId: string }

const BEERS = 'beer_logs bl JOIN groups g ON g.id = bl.group_id'

/** The WHERE clause for a scope. Its parameters come first, so a query's own start at `next`. */
function filterBeers(scope: BeerScope): { where: string; params: string[]; next: number } {
  const enabled = 'WHERE g.disabled = FALSE'
  if (scope === 'all') return { where: enabled, params: [], next: 1 }
  return 'groupId' in scope
    ? { where: `${enabled} AND bl.group_id = $1`, params: [scope.groupId], next: 2 }
    : { where: `${enabled} AND bl.user_id = $1`, params: [scope.userId], next: 2 }
}

// ─── Groups ──────────────────────────────────────────────────────────────────

const UNIQUE_VIOLATION = '23505'
const FOREIGN_KEY_VIOLATION = '23503'

const hasCode = (err: unknown, code: string) => (err as { code?: string }).code === code

/** Two groups can share a name, so a slug that is taken is retried with a suffix. */
async function withUniqueSlug<T>(
  name: string,
  sourceGroupId: string,
  insert: (slug: string) => Promise<T>,
): Promise<T> {
  const slug = toSlug(name)
  try {
    return await insert(slug)
  } catch (err) {
    if (!hasCode(err, UNIQUE_VIOLATION)) throw err
    const suffix = sourceGroupId
      .replace(/[^a-z0-9]/gi, '')
      .slice(-6)
      .toLowerCase()
    return insert(`${slug}-${suffix}`.slice(0, 128))
  }
}

/**
 * The group's id, creating it under the fallback name if it is new.
 * Never updates the name of an existing group — that is the group sync's job.
 */
export async function findOrCreateGroup(
  pool: pg.Pool,
  sourceGroupId: string,
  fallbackName: string,
): Promise<string> {
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM groups WHERE source_group_id = $1`,
    [sourceGroupId],
  )
  if (existing.rows[0]) return existing.rows[0].id

  return withUniqueSlug(fallbackName, sourceGroupId, async (slug) => {
    // The no-op update makes RETURNING yield the row when another request created it first.
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO groups (source_group_id, name, slug)
       VALUES ($1, $2, $3)
       ON CONFLICT (source_group_id) DO UPDATE SET
         source_group_id = groups.source_group_id
       RETURNING id`,
      [sourceGroupId, fallbackName, slug],
    )
    return rows[0].id
  })
}

export async function upsertGroup(
  pool: pg.Pool,
  sourceGroupId: string,
  name: string,
  avatarUrl?: string | null,
  inviteCode?: string | null,
): Promise<void> {
  await withUniqueSlug(name, sourceGroupId, (slug) =>
    pool.query(
      `INSERT INTO groups (source_group_id, name, slug, avatar_url, invite_code)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (source_group_id) DO UPDATE SET
         name = EXCLUDED.name,
         avatar_url = COALESCE(EXCLUDED.avatar_url, groups.avatar_url),
         invite_code = COALESCE(EXCLUDED.invite_code, groups.invite_code)`,
      [sourceGroupId, name, slug, avatarUrl ?? null, inviteCode ?? null],
    ),
  )
}

export async function findGroupBySlug(
  pool: pg.Pool,
  slug: string,
): Promise<Omit<GroupProfileResponse, 'totalBeers'> | null> {
  const { rows } = await pool.query<Omit<GroupProfileResponse, 'totalBeers'>>(
    `SELECT id, name, slug, avatar_url AS "avatarUrl", created_at AS "createdAt", joinable
     FROM groups WHERE slug = $1 AND hidden = FALSE AND disabled = FALSE`,
    [slug],
  )
  return rows[0] ?? null
}

export async function getGroupInviteCode(pool: pg.Pool, slug: string): Promise<string | null> {
  const { rows } = await pool.query<{ inviteCode: string | null }>(
    `SELECT invite_code AS "inviteCode"
     FROM groups
     WHERE slug = $1 AND joinable = TRUE AND hidden = FALSE AND disabled = FALSE`,
    [slug],
  )
  return rows[0]?.inviteCode ?? null
}

export async function listGroups(
  pool: pg.Pool,
  limit: number,
  offset: number,
  search?: string,
): Promise<{ items: GroupListItem[]; total: number }> {
  const filter = search ?? null
  const { rows: countRows } = await pool.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count
     FROM groups g
     WHERE ($1::text IS NULL OR g.name ILIKE '%' || $1 || '%')
       AND g.hidden = FALSE AND g.disabled = FALSE`,
    [filter],
  )
  const { rows } = await pool.query<GroupListItem>(
    `SELECT
       g.id,
       g.name,
       g.slug,
       g.avatar_url AS "avatarUrl",
       g.favorite,
       g.joinable,
       COUNT(DISTINCT bl.user_id)::int AS "memberCount",
       COUNT(bl.id)::int AS "totalBeers"
     FROM groups g
     LEFT JOIN beer_logs bl ON bl.group_id = g.id
     WHERE ($1::text IS NULL OR g.name ILIKE '%' || $1 || '%')
       AND g.hidden = FALSE AND g.disabled = FALSE
     GROUP BY g.id
     ORDER BY g.favorite DESC, g.name ASC
     LIMIT $2 OFFSET $3`,
    [filter, limit, offset],
  )
  return { items: rows, total: countRows[0].count }
}

export async function getTopGroups(pool: pg.Pool): Promise<TopGroup[]> {
  const { rows } = await pool.query<TopGroup>(
    `SELECT g.id, g.name, g.slug, g.avatar_url AS "avatarUrl",
            COUNT(bl.id)::int AS "totalBeers",
            COUNT(DISTINCT bl.user_id)::int AS "memberCount"
     FROM groups g
     JOIN beer_logs bl ON bl.group_id = g.id
     WHERE g.hidden = FALSE AND g.disabled = FALSE
     GROUP BY g.id
     ORDER BY "totalBeers" DESC, g.name
     LIMIT 5`,
  )
  return rows
}

// ─── Users ───────────────────────────────────────────────────────────────────

/** Returns the user's id. */
export async function upsertUser(
  pool: pg.Pool,
  params: {
    identityHash: string
    pushName: string | null
    countryCode: string | null
  },
): Promise<string> {
  const { identityHash, pushName, countryCode } = params
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (identity_hash, identity_keyed, country_code, push_name)
     VALUES ($1, TRUE, $2, $3)
     ON CONFLICT (identity_hash) DO UPDATE SET
       country_code = COALESCE(users.country_code, EXCLUDED.country_code),
       push_name    = COALESCE(users.push_name,    EXCLUDED.push_name),
       pseudo_name  = COALESCE(users.pseudo_name,  EXCLUDED.pseudo_name),
       slug         = COALESCE(users.slug,         EXCLUDED.slug)
     RETURNING id`,
    [identityHash, countryCode, pushName],
  )
  return rows[0].id
}

const USER_SUMMARY_COLUMNS = `id, display_name AS "displayName", pseudo_name AS "pseudoName",
            slug, country_code AS "countryCode"`

export async function findUserBySlug(
  pool: pg.Pool,
  slug: string,
): Promise<UserProfileResponse | null> {
  const { rows } = await pool.query<UserProfileResponse>(
    `SELECT ${USER_SUMMARY_COLUMNS}, created_at AS "createdAt"
     FROM users WHERE slug = $1`,
    [slug],
  )
  return rows[0] ?? null
}

export async function searchUsers(
  pool: pg.Pool,
  identity: IdentityHasher,
  q: string,
  limit: number,
): Promise<UserSummary[]> {
  // Try to parse as a phone number first. If libphonenumber accepts it as a
  // valid E.164 number, hash it as ingestion does and match on identity_hash.
  const normalisedPhone = normalisePhoneForSearch(q)

  if (normalisedPhone !== null) {
    const { rows } = await pool.query<UserSummary>(
      `SELECT ${USER_SUMMARY_COLUMNS} FROM users WHERE identity_hash = $1`,
      [identity.hash(`wa:${normalisedPhone}`)],
    )
    return rows
  }

  const { rows } = await pool.query<UserSummary>(
    `SELECT ${USER_SUMMARY_COLUMNS}
     FROM users
     WHERE pseudo_name IS NOT NULL
       AND word_similarity($1, pseudo_name) > 0.4
     ORDER BY word_similarity($1, pseudo_name) DESC
     LIMIT $2`,
    [q, limit],
  )
  return rows
}

// ─── Beer Logs ────────────────────────────────────────────────────────────────

// Without this, an ingest and a revoke of the same message can each miss the
// other's write under READ COMMITTED, leaving a revoked beer in place.
async function lockMessage(
  client: Queryable,
  sourceGroupId: string,
  sourceMessageId: string,
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`, [
    sourceGroupId,
    sourceMessageId,
  ])
}

export async function insertBeerLog(
  pool: pg.Pool,
  p: {
    userId: string
    groupId: string
    sourceGroupId: string
    photoUrl: string
    loggedAt: string
    sourceMessageId: string
    photoHash?: string
  },
): Promise<BeerLogOutcome> {
  return withTransaction(pool, async (client) => {
    await lockMessage(client, p.sourceGroupId, p.sourceMessageId)

    const { rowCount: revoked } = await client.query(
      `SELECT 1 FROM beer_log_revocations
        WHERE source_group_id = $1 AND source_message_id = $2`,
      [p.sourceGroupId, p.sourceMessageId],
    )
    if (revoked) return 'revoked'

    const { rowCount } = await client.query(
      `INSERT INTO beer_logs (user_id, group_id, photo_url, logged_at, source_message_id, photo_hash)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (group_id, source_message_id) WHERE source_message_id IS NOT NULL
         DO NOTHING`,
      [p.userId, p.groupId, p.photoUrl, p.loggedAt, p.sourceMessageId, p.photoHash ?? null],
    )
    return rowCount ? 'created' : 'duplicate'
  })
}

// The tombstone is written even when there is no row: the revoke can arrive
// before the message.
export async function revokeBeerLog(
  pool: pg.Pool,
  sourceGroupId: string,
  sourceMessageId: string,
): Promise<{ id: string; photoUrl: string } | null> {
  return withTransaction(pool, async (client) => {
    await lockMessage(client, sourceGroupId, sourceMessageId)

    await client.query(
      `INSERT INTO beer_log_revocations (source_group_id, source_message_id)
       VALUES ($1, $2)
       ON CONFLICT (source_group_id, source_message_id) DO NOTHING`,
      [sourceGroupId, sourceMessageId],
    )

    const { rows } = await client.query<{ id: string; photoUrl: string }>(
      `DELETE FROM beer_logs bl
        USING groups g
        WHERE bl.group_id = g.id
          AND g.source_group_id = $1
          AND bl.source_message_id = $2
        RETURNING bl.id, bl.photo_url AS "photoUrl"`,
      [sourceGroupId, sourceMessageId],
    )
    return rows[0] ?? null
  })
}

// ─── Reactions ───────────────────────────────────────────────────────────────

export async function findBeerLogIdByMessage(
  pool: pg.Pool,
  sourceGroupId: string,
  sourceMessageId: string,
): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT bl.id FROM beer_logs bl
       JOIN groups g ON g.id = bl.group_id
      WHERE g.source_group_id = $1 AND bl.source_message_id = $2`,
    [sourceGroupId, sourceMessageId],
  )
  return rows[0]?.id ?? null
}

// Redeliveries arrive out of order, so only a change at least as recent as the
// stored one is applied.
export async function upsertBeerLogReaction(
  pool: pg.Pool,
  p: { beerLogId: string; userId: string; emoji: string | null; reactedAt: string },
): Promise<BeerLogReactionOutcome> {
  try {
    await pool.query(
      `INSERT INTO beer_log_reactions (beer_log_id, user_id, emoji, reacted_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (beer_log_id, user_id) DO UPDATE SET
         emoji      = EXCLUDED.emoji,
         reacted_at = EXCLUDED.reacted_at
       WHERE beer_log_reactions.reacted_at <= EXCLUDED.reacted_at`,
      [p.beerLogId, p.userId, p.emoji, p.reactedAt],
    )
    return 'stored'
  } catch (err) {
    // The beer was revoked after it was looked up.
    if (hasCode(err, FOREIGN_KEY_VIOLATION)) return 'not-a-beer'
    throw err
  }
}

// Removed reactions keep their row with a NULL emoji, so they are left out here.
const REACTION_SUMMARY_SQL = `
  COALESCE((
    SELECT json_agg(json_build_object('emoji', s.emoji, 'count', s.n) ORDER BY s.n DESC, s.first)
    FROM (
      SELECT emoji, COUNT(*)::int AS n, MIN(reacted_at) AS first
      FROM beer_log_reactions
      WHERE beer_log_id = bl.id AND emoji IS NOT NULL
      GROUP BY emoji
    ) s
  ), '[]'::json)`

export async function getReactionSummary(
  pool: pg.Pool,
  beerLogId: string,
): Promise<ReactionSummary> {
  const { rows } = await pool.query<{ reactions: ReactionSummary }>(
    `SELECT ${REACTION_SUMMARY_SQL} AS reactions FROM beer_logs bl WHERE bl.id = $1`,
    [beerLogId],
  )
  return rows[0]?.reactions ?? []
}

// ─── Feed ────────────────────────────────────────────────────────────────────

const USER_JSON = `json_build_object('id', u.id, 'displayName', u.display_name,
         'pseudoName', u.pseudo_name, 'slug', u.slug, 'countryCode', u.country_code)`

const FEED_ITEM_COLUMNS = `
       bl.id,
       bl.photo_url AS "photoUrl",
       bl.logged_at AS "loggedAt",
       ${USER_JSON} AS user,
       json_build_object('id', g.id, 'name', g.name, 'slug', g.slug) AS group,
       ${REACTION_SUMMARY_SQL} AS reactions`

export async function getFeed(
  pool: pg.Pool,
  scope: BeerScope,
  limit: number,
  offset: number,
): Promise<{ items: FeedItem[]; total: number }> {
  const total = await countBeers(pool, scope)
  const { where, params, next } = filterBeers(scope)
  const { rows } = await pool.query<FeedItem>(
    `SELECT ${FEED_ITEM_COLUMNS}
     FROM ${BEERS} JOIN users u ON u.id = bl.user_id
     ${where}
     ORDER BY bl.logged_at DESC
     LIMIT $${next} OFFSET $${next + 1}`,
    [...params, limit, offset],
  )
  return { items: rows, total }
}

// Ranked by how many people currently react to it; a tie goes to the newer beer.
export async function getBeerOfTheWeek(pool: pg.Pool): Promise<FeedItem | null> {
  const { rows } = await pool.query<FeedItem>(
    `SELECT ${FEED_ITEM_COLUMNS}
     FROM ${BEERS} JOIN users u ON u.id = bl.user_id
     JOIN (
       SELECT beer_log_id, COUNT(*) AS n
       FROM beer_log_reactions
       WHERE emoji IS NOT NULL
       GROUP BY beer_log_id
     ) rc ON rc.beer_log_id = bl.id
     WHERE g.disabled = FALSE AND bl.logged_at >= now() - interval '7 days'
     ORDER BY rc.n DESC, bl.logged_at DESC
     LIMIT 1`,
  )
  return rows[0] ?? null
}

type LatestBeer = NonNullable<Extract<SseEvent, { type: 'count' }>['latestBeer']>

/** The newest beer, in the shape the live stream sends. */
export async function getLatestBeer(pool: pg.Pool): Promise<LatestBeer | null> {
  const { rows } = await pool.query<LatestBeer>(
    `SELECT bl.id, bl.photo_url AS "photoUrl", bl.logged_at AS "loggedAt",
            u.display_name AS "userName", u.slug AS "userSlug",
            g.name AS "groupName", g.slug AS "groupSlug",
            u.country_code AS "countryCode"
     FROM ${BEERS} JOIN users u ON u.id = bl.user_id
     WHERE g.disabled = FALSE
     ORDER BY bl.logged_at DESC LIMIT 1`,
  )
  return rows[0] ?? null
}

// ─── Leaderboard ──────────────────────────────────────────────────────────────

export async function getLeaderboard(
  pool: pg.Pool,
  scope: BeerScope,
  limit: number,
  offset: number,
): Promise<LeaderboardEntry[]> {
  const { where, params, next } = filterBeers(scope)
  // RANK() runs before LIMIT/OFFSET, so ranks hold across pages.
  // Ties are ordered by user id so pages don't overlap or skip.
  const { rows } = await pool.query<LeaderboardEntry>(
    `SELECT
       RANK() OVER (ORDER BY COUNT(*) DESC)::int AS rank,
       COUNT(*)::int AS "beerCount",
       ${USER_JSON} AS user
     FROM ${BEERS} JOIN users u ON u.id = bl.user_id
     ${where}
     GROUP BY u.id
     ORDER BY COUNT(*) DESC, u.id
     LIMIT $${next} OFFSET $${next + 1}`,
    [...params, limit, offset],
  )
  return rows
}

// ─── Stats ────────────────────────────────────────────────────────────────────

export async function countBeers(pool: pg.Pool, scope: BeerScope): Promise<number> {
  const { where, params } = filterBeers(scope)
  const { rows } = await pool.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM ${BEERS} ${where}`,
    params,
  )
  return rows[0].count
}

export async function countDrinkers(pool: pg.Pool, scope: BeerScope): Promise<number> {
  const { where, params } = filterBeers(scope)
  const { rows } = await pool.query<{ count: number }>(
    `SELECT COUNT(DISTINCT bl.user_id)::int AS count FROM ${BEERS} ${where}`,
    params,
  )
  return rows[0].count
}

export async function getStats(pool: pg.Pool, scope: BeerScope): Promise<GlobalStatsResponse> {
  const { where, params } = filterBeers(scope)
  const { rows: totals } = await pool.query<
    Pick<
      GlobalStatsResponse,
      'totalBeers' | 'activeMemberCount' | 'activeGroupCount' | 'daysActive'
    >
  >(
    `SELECT
       COUNT(*)::int                           AS "totalBeers",
       COUNT(DISTINCT bl.user_id)::int         AS "activeMemberCount",
       COUNT(DISTINCT bl.group_id)::int        AS "activeGroupCount",
       COUNT(DISTINCT bl.logged_at::date)::int AS "daysActive"
     FROM ${BEERS} ${where}`,
    params,
  )
  const { rows: peaks } = await pool.query<ActivityDay>(
    `SELECT bl.logged_at::date::text AS date, COUNT(*)::int AS count
     FROM ${BEERS} ${where}
     GROUP BY 1 ORDER BY 2 DESC LIMIT 1`,
    params,
  )

  const { totalBeers, daysActive } = totals[0]
  return {
    ...totals[0],
    avgPerDay: daysActive > 0 ? Math.round((totalBeers / daysActive) * 10) / 10 : 0,
    peakDay: peaks[0] ?? null,
  }
}

export async function getActivity(
  pool: pg.Pool,
  scope: BeerScope,
  lastDays: number,
): Promise<ActivityDay[]> {
  const { where, params, next } = filterBeers(scope)
  const { rows } = await pool.query<ActivityDay>(
    `SELECT bl.logged_at::date::text AS date, COUNT(*)::int AS count
     FROM ${BEERS} ${where} AND bl.logged_at >= NOW() - $${next} * INTERVAL '1 day'
     GROUP BY 1 ORDER BY 1 ASC`,
    [...params, lastDays],
  )
  return rows
}

/** Always 24 buckets; hours without beers are 0. */
export async function getHourly(pool: pg.Pool, scope: BeerScope): Promise<HourBucket[]> {
  const { where, params } = filterBeers(scope)
  const { rows } = await pool.query<HourBucket>(
    `SELECT EXTRACT(HOUR FROM bl.logged_at)::int AS hour, COUNT(*)::int AS count
     FROM ${BEERS} ${where}
     GROUP BY 1`,
    params,
  )
  const counts = new Map(rows.map((r) => [r.hour, r.count]))
  return Array.from({ length: 24 }, (_, hour) => ({ hour, count: counts.get(hour) ?? 0 }))
}

export async function getMonthly(pool: pg.Pool, scope: BeerScope): Promise<MonthBucket[]> {
  const { where, params } = filterBeers(scope)
  const { rows } = await pool.query<MonthBucket>(
    `SELECT TO_CHAR(DATE_TRUNC('month', bl.logged_at), 'YYYY-MM') AS month,
            COUNT(*)::int AS count
     FROM ${BEERS} ${where}
     GROUP BY 1 ORDER BY 1 ASC`,
    params,
  )
  return rows
}

export async function getCountries(pool: pg.Pool): Promise<CountryStat[]> {
  const { rows } = await pool.query<CountryStat>(
    `SELECT u.country_code AS "countryCode",
            COUNT(*)::int AS "beerCount",
            COUNT(DISTINCT bl.user_id)::int AS "userCount"
     FROM ${BEERS} JOIN users u ON u.id = bl.user_id
     WHERE g.disabled = FALSE AND u.country_code IS NOT NULL
     GROUP BY u.country_code
     ORDER BY COUNT(*) DESC`,
  )
  return rows
}

export async function getUserStats(
  pool: pg.Pool,
  userId: string,
): Promise<Omit<UserStatsResponse, 'userId'>> {
  const { where, params } = filterBeers({ userId })
  const { rows } = await pool.query<{ logged_at: string }>(
    `SELECT bl.logged_at
     FROM ${BEERS} ${where}`,
    params,
  )

  const dates = rows.map((r) => new Date(r.logged_at))
  const now = new Date()

  const totalBeers = dates.length
  const thisMonth = dates.filter(
    (d) => d.getUTCFullYear() === now.getUTCFullYear() && d.getUTCMonth() === now.getUTCMonth(),
  ).length
  const thisYear = dates.filter((d) => d.getUTCFullYear() === now.getUTCFullYear()).length

  const { currentStreak, longestStreak } = computeStreaks(dates)
  const favoriteHour = computeFavoriteHour(dates)

  return { totalBeers, thisMonth, thisYear, currentStreak, longestStreak, favoriteHour }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function toSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 128) || 'group'
  )
}

const DAY_MS = 86_400_000

export function computeStreaks(dates: Date[]): { currentStreak: number; longestStreak: number } {
  if (dates.length === 0) return { currentStreak: 0, longestStreak: 0 }

  // Dedupe to unique UTC days
  const days = [...new Set(dates.map((d) => d.toISOString().slice(0, 10)))].sort()

  let longestStreak = 1
  let run = 1
  for (let i = 1; i < days.length; i++) {
    run = Date.parse(days[i]) - Date.parse(days[i - 1]) === DAY_MS ? run + 1 : 1
    longestStreak = Math.max(longestStreak, run)
  }

  // `run` is now the streak ending on the last day logged. It is still going if that
  // was today, or yesterday with today's beer yet to come.
  const yesterday = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10)
  return { currentStreak: days[days.length - 1] >= yesterday ? run : 0, longestStreak }
}

export function computeFavoriteHour(dates: Date[]): number | null {
  if (dates.length < 5) return null
  const counts = new Array<number>(24).fill(0)
  for (const d of dates) counts[d.getUTCHours()]++
  const max = Math.max(...counts)
  return counts.indexOf(max)
}
