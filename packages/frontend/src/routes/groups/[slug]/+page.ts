import type { PageLoad } from './$types'
import { error } from '@sveltejs/kit'
import {
  getGroupProfile,
  getGroupFeed,
  getGroupLeaderboard,
  getGroupStats,
  getGroupActivity,
  getGroupHourly,
  getGroupMonthly,
} from '$lib/api'
import { deferred } from '$lib/deferred'

export const load: PageLoad = async ({ fetch, params }) => {
  try {
    const [profile, feed, leaderboard, stats] = await Promise.all([
      getGroupProfile(fetch, params.slug),
      getGroupFeed(fetch, params.slug, { limit: 20, offset: 0 }),
      getGroupLeaderboard(fetch, params.slug, { limit: 20, offset: 0 }),
      getGroupStats(fetch, params.slug),
    ])
    return {
      profile,
      feed,
      leaderboard,
      stats,
      // Deferred: resolved in the page component after initial render
      activity: deferred(getGroupActivity(fetch, params.slug), { days: [] }),
      hourly: deferred(getGroupHourly(fetch, params.slug), { hours: [] }),
      monthly: deferred(getGroupMonthly(fetch, params.slug), { months: [] }),
    }
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string }
    error(err.status ?? 500, err.message ?? 'Unknown error')
  }
}
