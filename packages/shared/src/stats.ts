import { z } from 'zod'
import { GroupSummarySchema } from './group.js'

// GET /v1/groups/:groupId/stats
export const GroupStatsResponseSchema = z.object({
  totalBeers: z.number().int(),
  activeMemberCount: z.number().int(),
  daysActive: z.number().int(),
  avgPerDay: z.number(),
  peakDay: z.object({ date: z.string(), count: z.number().int() }).nullable(),
})
export type GroupStatsResponse = z.infer<typeof GroupStatsResponseSchema>

// GET /v1/global/stats
export const GlobalStatsResponseSchema = GroupStatsResponseSchema.extend({
  activeGroupCount: z.number().int(),
})
export type GlobalStatsResponse = z.infer<typeof GlobalStatsResponseSchema>

// GET …/activity, …/hourly and …/monthly — the same for global, groups and users
export const ActivityDaySchema = z.object({
  date: z.string(),
  count: z.number().int(),
})
export type ActivityDay = z.infer<typeof ActivityDaySchema>

export const HourBucketSchema = z.object({
  hour: z.number().int().min(0).max(23),
  count: z.number().int(),
})
export type HourBucket = z.infer<typeof HourBucketSchema>

export const MonthBucketSchema = z.object({
  month: z.string(),
  count: z.number().int(),
})
export type MonthBucket = z.infer<typeof MonthBucketSchema>

export const ActivityResponseSchema = z.object({ days: z.array(ActivityDaySchema) })
export type ActivityResponse = z.infer<typeof ActivityResponseSchema>

export const HourlyResponseSchema = z.object({ hours: z.array(HourBucketSchema) })
export type HourlyResponse = z.infer<typeof HourlyResponseSchema>

export const MonthlyResponseSchema = z.object({ months: z.array(MonthBucketSchema) })
export type MonthlyResponse = z.infer<typeof MonthlyResponseSchema>

// GET /v1/global/countries
export const CountryStatSchema = z.object({
  countryCode: z.string().length(2),
  beerCount: z.number().int().nonnegative(),
  userCount: z.number().int().nonnegative(),
})
export type CountryStat = z.infer<typeof CountryStatSchema>

export const GlobalCountriesResponseSchema = z.array(CountryStatSchema)
export type GlobalCountriesResponse = z.infer<typeof GlobalCountriesResponseSchema>

// GET /v1/global/highlights — the leading groups
export const TopGroupSchema = GroupSummarySchema.extend({
  avatarUrl: z.string().url().nullable(),
  totalBeers: z.number().int().nonnegative(),
  memberCount: z.number().int().nonnegative(),
})
export type TopGroup = z.infer<typeof TopGroupSchema>

export const GlobalHighlightsResponseSchema = z.object({
  topGroups: z.array(TopGroupSchema),
})
export type GlobalHighlightsResponse = z.infer<typeof GlobalHighlightsResponseSchema>
