import {
  BeerLogRequestSchema,
  BeerLogResponseSchema,
  BeerLogDeleteResponseSchema,
  BeerLogReactionRequestSchema,
  BeerLogReactionResponseSchema,
  type BeerLogRequest,
  type BeerLogOutcome,
  type BeerLogReactionRequest,
  type BeerLogReactionOutcome,
} from '@omb/shared'
import { config } from './config.js'
import { pino } from 'pino'

const logger = pino({ name: 'forwarder', level: config.LOG_LEVEL })

/** Auth for /v1/internal/* — see packages/backend/src/lib/internal-auth.ts. */
export function internalAuthHeader(): Record<string, string> {
  return { Authorization: `Bearer ${config.INTERNAL_API_TOKEN}` }
}

/** Calls a /v1/internal endpoint. `what` names the payload in the log when it is refused. */
async function callBackend(
  method: 'POST' | 'DELETE',
  path: string,
  what: string,
  payload?: unknown,
): Promise<unknown> {
  const response = await fetch(`${config.BACKEND_URL}/v1/internal/${path}`, {
    method,
    headers: {
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...internalAuthHeader(),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(10_000),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '(unreadable)')
    logger.error({ status: response.status, body: text }, `Backend rejected ${what}`)
    throw new Error(`Backend returned ${response.status}`)
  }
  return response.json()
}

export async function forwardBeerLog(payload: BeerLogRequest): Promise<BeerLogOutcome> {
  const body = BeerLogRequestSchema.parse(payload)
  return BeerLogResponseSchema.parse(await callBackend('POST', 'beer-log', 'beer log', body))
    .outcome
}

export async function forwardBeerLogReaction(
  payload: BeerLogReactionRequest,
): Promise<BeerLogReactionOutcome> {
  const body = BeerLogReactionRequestSchema.parse(payload)
  const response = await callBackend('POST', 'beer-log/reaction', 'reaction', body)
  return BeerLogReactionResponseSchema.parse(response).outcome
}

/** Returns the photo URL to delete, or null if no beer log matched. */
export async function forwardDeleteBeerLog(
  sourceMessageId: string,
  sourceGroupId: string,
): Promise<string | null> {
  const path =
    `beer-log/by-message/${encodeURIComponent(sourceMessageId)}` +
    `?sourceGroupId=${encodeURIComponent(sourceGroupId)}`
  const response = await callBackend('DELETE', path, 'beer log delete')
  return BeerLogDeleteResponseSchema.parse(response).photoUrl ?? null
}
