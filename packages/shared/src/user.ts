import { z } from 'zod'
import { UuidSchema, IsoDatetimeSchema, SlugSchema } from './primitives.js'

// The public view of a user, embedded in feed items and leaderboards
export const UserSummarySchema = z.object({
  id: UuidSchema,
  displayName: z.string().nullable(),
  pseudoName: z.string().nullable(),
  slug: SlugSchema,
  countryCode: z.string().length(2).nullable(),
})
export type UserSummary = z.infer<typeof UserSummarySchema>

// GET /v1/users/:userId
export const UserProfileResponseSchema = UserSummarySchema.extend({
  createdAt: IsoDatetimeSchema,
})
export type UserProfileResponse = z.infer<typeof UserProfileResponseSchema>
