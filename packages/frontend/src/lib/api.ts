import type {
  GlobalCountResponse,
  GlobalStatsResponse,
  GlobalCountriesResponse,
  GlobalHighlightsResponse,
  BeerOfTheWeekResponse,
  FeedItem,
  GroupLeaderboardResponse,
  GroupProfileResponse,
  GroupListItem,
  GroupInviteResponse,
  GroupStatsResponse,
  UserProfileResponse,
  UserStatsResponse,
  UserSearchResponse,
  ActivityResponse,
  HourlyResponse,
  MonthlyResponse,
} from '@omb/shared'

type Fetch = typeof globalThis.fetch

type PaginatedResponse<T> = {
  items: T[]
  total: number
  limit: number
  offset: number
}

type Pagination = {
  limit?: number
  offset?: number
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function get<T>(
  fetch: Fetch,
  path: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const query = search.toString()
  const res = await fetch(`/api/v1${path}${query && `?${query}`}`)
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new ApiError(res.status, body?.message ?? body?.error ?? res.statusText)
  }
  return res.json() as Promise<T>
}

// ── Global ───────────────────────────────────────────────────────────────────

export const getGlobalCount = (fetch: Fetch) => get<GlobalCountResponse>(fetch, '/global/count')

export const getGlobalFeed = (fetch: Fetch, page?: Pagination) =>
  get<PaginatedResponse<FeedItem>>(fetch, '/global/feed', page)

export const getGlobalStats = (fetch: Fetch) => get<GlobalStatsResponse>(fetch, '/global/stats')

export const getGlobalActivity = (fetch: Fetch) => get<ActivityResponse>(fetch, '/global/activity')

export const getGlobalHourly = (fetch: Fetch) => get<HourlyResponse>(fetch, '/global/hourly')

export const getGlobalMonthly = (fetch: Fetch) => get<MonthlyResponse>(fetch, '/global/monthly')

export const getGlobalCountries = (fetch: Fetch) =>
  get<GlobalCountriesResponse>(fetch, '/global/countries')

// A failure hides the card rather than failing the home page with it.
export const getBeerOfTheWeek = (fetch: Fetch) =>
  get<BeerOfTheWeekResponse>(fetch, '/global/beer-of-the-week').catch(() => ({ beer: null }))

// A failure leaves the top-groups card empty rather than failing the page.
export const getGlobalHighlights = (fetch: Fetch) =>
  get<GlobalHighlightsResponse>(fetch, '/global/highlights').catch(() => ({ topGroups: [] }))

// ── Groups ───────────────────────────────────────────────────────────────────

export const getGroups = (fetch: Fetch, page?: Pagination) =>
  get<PaginatedResponse<GroupListItem>>(fetch, '/groups', page)

export const getGroupProfile = (fetch: Fetch, slug: string) =>
  get<GroupProfileResponse>(fetch, `/groups/${slug}`)

export const getGroupFeed = (fetch: Fetch, slug: string, page?: Pagination) =>
  get<PaginatedResponse<FeedItem>>(fetch, `/groups/${slug}/feed`, page)

export const getGroupLeaderboard = (fetch: Fetch, slug: string, page?: Pagination) =>
  get<GroupLeaderboardResponse>(fetch, `/groups/${slug}/leaderboard`, page)

export const getGroupStats = (fetch: Fetch, slug: string) =>
  get<GroupStatsResponse>(fetch, `/groups/${slug}/stats`)

export const getGroupActivity = (fetch: Fetch, slug: string) =>
  get<ActivityResponse>(fetch, `/groups/${slug}/activity`)

export const getGroupHourly = (fetch: Fetch, slug: string) =>
  get<HourlyResponse>(fetch, `/groups/${slug}/hourly`)

export const getGroupMonthly = (fetch: Fetch, slug: string) =>
  get<MonthlyResponse>(fetch, `/groups/${slug}/monthly`)

export const getGroupInviteCode = (fetch: Fetch, slug: string) =>
  get<GroupInviteResponse>(fetch, `/groups/${slug}/invite-code`)

// ── Users ────────────────────────────────────────────────────────────────────

export const searchUsers = (fetch: Fetch, q: string) =>
  get<UserSearchResponse>(fetch, '/users/search', { q })

export const getUserProfile = (fetch: Fetch, slug: string) =>
  get<UserProfileResponse>(fetch, `/users/${slug}`)

export const getUserStats = (fetch: Fetch, slug: string) =>
  get<UserStatsResponse>(fetch, `/users/${slug}/stats`)

export const getUserFeed = (fetch: Fetch, slug: string, page?: Pagination) =>
  get<PaginatedResponse<FeedItem>>(fetch, `/users/${slug}/feed`, page)

export const getUserActivity = (fetch: Fetch, slug: string) =>
  get<ActivityResponse>(fetch, `/users/${slug}/activity`)

export const getUserHourly = (fetch: Fetch, slug: string) =>
  get<HourlyResponse>(fetch, `/users/${slug}/hourly`)

export const getUserMonthly = (fetch: Fetch, slug: string) =>
  get<MonthlyResponse>(fetch, `/users/${slug}/monthly`)
