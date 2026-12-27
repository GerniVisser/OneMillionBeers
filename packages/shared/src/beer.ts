import { z } from 'zod'
import { UuidSchema, IsoDatetimeSchema } from './primitives.js'
import { UserSummarySchema } from './user.js'
import { GroupSummarySchema } from './group.js'

// POST /v1/internal/beer-log (Collector → Backend)
// groupName is only used when the group is new; the group sync owns the real name
// sourceGroupId and senderId are raw platform ids — the backend hashes them before storing
export const BeerLogRequestSchema = z.object({
  sourceGroupId: z.string().min(1),
  groupName: z.string().min(1).max(512),
  senderId: z.string().min(1),
  timestamp: IsoDatetimeSchema,
  photoUrl: z.string().url(),
  pushName: z.string().max(512).nullable().optional(),
  sourceMessageId: z.string().min(1), // with sourceGroupId, the dedup key
  photoHash: z.string().length(64).optional(), // SHA-256 hex digest
})
export type BeerLogRequest = z.infer<typeof BeerLogRequestSchema>

// POST /v1/internal/beer-log response (Backend → Collector)
export const BeerLogResponseSchema = z.object({
  ok: z.literal(true),
  outcome: z.enum(['created', 'duplicate', 'revoked']),
})
export type BeerLogResponse = z.infer<typeof BeerLogResponseSchema>
export type BeerLogOutcome = BeerLogResponse['outcome']

// DELETE /v1/internal/beer-log/by-message/:sourceMessageId?sourceGroupId= (Collector → Backend)
export const BeerLogDeleteResponseSchema = z.object({
  ok: z.boolean(),
  photoUrl: z.string().url().optional(),
})
export type BeerLogDeleteResponse = z.infer<typeof BeerLogDeleteResponseSchema>

// POST /v1/internal/beer-log/reaction (Collector → Backend)
// emoji is null when the reactor removed their reaction
export const BeerLogReactionRequestSchema = z.object({
  sourceGroupId: z.string().min(1),
  sourceMessageId: z.string().min(1), // the photo reacted to
  reactorId: z.string().min(1),
  emoji: z.string().min(1).max(64).nullable(),
  timestamp: IsoDatetimeSchema,
})
export type BeerLogReactionRequest = z.infer<typeof BeerLogReactionRequestSchema>

export const BeerLogReactionResponseSchema = z.object({
  ok: z.literal(true),
  outcome: z.enum(['stored', 'not-a-beer']),
})
export type BeerLogReactionResponse = z.infer<typeof BeerLogReactionResponseSchema>
export type BeerLogReactionOutcome = BeerLogReactionResponse['outcome']

// Most-used emoji first
export const ReactionSummarySchema = z.array(
  z.object({
    emoji: z.string().min(1),
    count: z.number().int().positive(),
  }),
)
export type ReactionSummary = z.infer<typeof ReactionSummarySchema>

// Feed item — used for both group feed and global feed
// createdAt excluded (DB bookkeeping, not displayed)
export const FeedItemSchema = z.object({
  id: UuidSchema,
  photoUrl: z.string().url(),
  loggedAt: IsoDatetimeSchema,
  user: UserSummarySchema,
  group: GroupSummarySchema,
  reactions: ReactionSummarySchema,
})
export type FeedItem = z.infer<typeof FeedItemSchema>
