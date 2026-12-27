import type { ActivityDay, FeedItem, HourBucket, SseEvent } from '@omb/shared'

export const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

export type StatTile = {
  label: string
  value: string
  note?: string | null
  /** Colours the note: up is good news, down is plain. */
  trend?: 'up' | 'down'
}

export interface WeekdayEntry {
  name: string
  count: number
  pct: number
}

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

export function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
}

function getWeekdayBreakdown(days: ActivityDay[]): WeekdayEntry[] {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const counts = new Array(7).fill(0)
  for (const d of days) {
    const dt = new Date(d.date + 'T12:00:00')
    counts[dt.getDay()] += d.count
  }
  const max = Math.max(...counts, 1)
  return names.map((name, i) => ({ name, count: counts[i], pct: counts[i] / max }))
}

function getWeekStart(): Date {
  const now = new Date()
  const daysFromMonday = (now.getDay() + 6) % 7
  const start = new Date(now)
  start.setDate(now.getDate() - daysFromMonday)
  start.setHours(0, 0, 0, 0)
  return start
}

export function getThisWeekBreakdown(days: ActivityDay[]): WeekdayEntry[] {
  const weekStart = getWeekStart()
  return getWeekdayBreakdown(days.filter((d) => new Date(d.date + 'T12:00:00') >= weekStart))
}

/** The busiest day; the earliest wins a tie. */
export function getPeakWeekday(entries: WeekdayEntry[]): WeekdayEntry {
  return entries.reduce((a, b) => (b.count > a.count ? b : a))
}

export function getPeakHour(hours: HourBucket[]): string | null {
  const max = hours.reduce((a, b) => (b.count > a.count ? b : a), { hour: -1, count: 0 })
  if (max.count === 0) return null
  return formatHour(max.hour)
}

export function formatHour(h: number): string {
  if (h === 0) return '12am'
  if (h < 12) return `${h}am`
  if (h === 12) return '12pm'
  return `${h - 12}pm`
}

export function transformSseToFeedItem(
  latestBeer: NonNullable<Extract<SseEvent, { type: 'count' }>['latestBeer']>,
): FeedItem {
  return {
    id: latestBeer.id,
    photoUrl: latestBeer.photoUrl,
    loggedAt: latestBeer.loggedAt,
    user: {
      id: latestBeer.id,
      displayName: latestBeer.userName,
      pseudoName: null,
      slug: latestBeer.userSlug,
      countryCode: latestBeer.countryCode,
    },
    group: {
      id: latestBeer.id,
      name: latestBeer.groupName,
      slug: latestBeer.groupSlug,
    },
    reactions: [],
  }
}

// Activity dates are UTC calendar days, so these windows are counted in UTC too.
const DAY_MS = 86_400_000
const utcDay = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10)

/** Beers logged from `fromDaysAgo` up to and including `toDaysAgo` (0 = today). */
export function sumDays(days: ActivityDay[], fromDaysAgo: number, toDaysAgo: number): number {
  const from = utcDay(fromDaysAgo)
  const to = utcDay(toDaysAgo)
  return days.filter((d) => d.date >= from && d.date <= to).reduce((n, d) => n + d.count, 0)
}

export function sumThisMonth(days: ActivityDay[]): number {
  const month = utcDay(0).slice(0, 7)
  return days.filter((d) => d.date.startsWith(month)).reduce((n, d) => n + d.count, 0)
}

/** The last 7 days, and their % change on the 7 before (null when there is nothing to compare). */
function lastSevenDays(days: ActivityDay[]): { total: number; change: number | null } {
  const total = sumDays(days, 6, 0)
  const prev = sumDays(days, 13, 7)
  return { total, change: prev > 0 ? Math.round(((total - prev) / prev) * 100) : null }
}

export function lastSevenDaysTile(days: ActivityDay[]): StatTile {
  const { total, change } = lastSevenDays(days)
  const up = change !== null && change >= 0
  return {
    label: 'Last 7 days',
    value: total.toLocaleString(),
    note: change === null ? null : `${up ? '▲' : '▼'} ${Math.abs(change)}% vs week before`,
    trend: up ? 'up' : 'down',
  }
}
