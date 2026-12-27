import { createHash } from 'node:crypto'
import { type Logger } from 'pino'
import {
  uploadPhoto,
  deletePhoto,
  forwardBeerLog,
  forwardBeerLogReaction,
  forwardDeleteBeerLog,
} from '@omb/collector-core'
import { type BeerLogOutcome } from '@omb/shared'
import { handleSessionStatusChange } from './session-monitor.js'
import { syncGroup } from './group-sync.js'
import { rememberLid, resolveLid } from './lid-resolver.js'
import { UNNAMED_GROUP } from './group-name.js'
import { config } from './config.js'

const MAX_MEDIA_BYTES = 20 * 1024 * 1024 // 20 MB

let firstMessage = true

// A failure that a later attempt can get past (S3, the backend, or WAHA's media
// endpoint being down): the route answers 503 and WAHA delivers the event again.
// Safe because ingestion is idempotent.
export class RetryLater extends Error {}

export async function handleWebhookEvent(body: unknown, logger: Logger): Promise<void> {
  const event = (body as Record<string, unknown>)?.event
  if (typeof event !== 'string') return

  const session = ((body as Record<string, unknown>)?.session as string | undefined) ?? 'unknown'

  if (event === 'session.status') {
    const status = ((body as Record<string, unknown>).payload as Record<string, unknown>)?.status
    if (typeof status === 'string') {
      await handleSessionStatusChange(session, status, logger)
    }
    return
  }

  if (event === 'message') {
    await handleMessage(body as Record<string, unknown>, logger.child({ session }))
    return
  }

  if (event === 'message.revoked') {
    await handleRevokedMessage(body as Record<string, unknown>, logger.child({ session }))
    return
  }

  if (event === 'message.reaction') {
    await handleReaction(body as Record<string, unknown>, session, logger.child({ session }))
    return
  }

  if (event === 'group.v2.join') {
    // Sync now rather than at the next poll.
    const group = ((body as Record<string, unknown>).payload as Record<string, unknown> | undefined)
      ?.group as Record<string, unknown> | undefined
    const id = group?.id as string | undefined
    if (!id) return
    logger.info({ session, id }, 'Joined a WhatsApp group — syncing it now')
    await syncGroup(session, id, (group?.subject as string | undefined) ?? UNNAMED_GROUP, logger)
    return
  }

  // Unknown event — ignore silently
}

async function handleMessage(body: Record<string, unknown>, logger: Logger): Promise<void> {
  const payload = body.payload as Record<string, unknown>
  if (!payload) return

  if (firstMessage) {
    logger.debug(
      { fields: Object.keys(payload) },
      'First WAHA message payload — verifying field names',
    )
    firstMessage = false
  }

  const chatId = (payload.chatId ?? payload.to) as string | undefined
  if (!chatId?.endsWith('@g.us')) return

  const data = payload._data as Record<string, unknown> | undefined
  const dataKey = data?.key as Record<string, unknown> | undefined
  rememberLid(
    payload.participant as string | undefined,
    dataKey?.participantAlt as string | undefined,
  )

  const hasMedia = payload.hasMedia
  const media = payload.media as Record<string, unknown> | undefined
  const mimetype = media?.mimetype as string | undefined
  if (!hasMedia || !mimetype) return

  // WhatsApp re-encodes every photo message as JPEG; stickers are image/webp.
  if (mimetype !== 'image/jpeg') {
    logger.debug({ chatId, mimetype }, 'Media is not a JPEG photo — discarding')
    return
  }

  // An HD photo arrives as two messages with different ids and bytes: the
  // standard-quality parent, then this HD copy. The parent is the beer.
  if (isHdChild(payload)) {
    logger.info({ chatId }, 'HD copy of an already-received photo — discarding')
    return
  }

  // NOWEB's payload.id embeds the receiving participant, so it can differ between
  // our numbers. _data.key.id is the bare hash: the same for all, and what revokes carry.
  const payloadId = payload.id as string | undefined
  const sourceMessageId =
    (dataKey?.id as string | undefined) ?? payloadId?.split('_')[2] ?? payloadId
  if (!sourceMessageId) {
    logger.warn({ chatId }, 'Message has no ID — discarding')
    return
  }

  logger.debug({ chatId }, 'Processing photo from WhatsApp group')

  // WhatsApp's newer LID protocol uses a device-linked identifier (ends in @lid)
  // as the primary participant field instead of a phone number. Fall back to
  // _data.key.participantAlt which always carries the real phone JID.
  const participantRaw = payload.participant as string | undefined
  const isLid = participantRaw?.endsWith('@lid')
  const participantAlt = dataKey?.participantAlt as string | undefined

  const senderJid = (
    isLid && participantAlt ? participantAlt : (participantRaw ?? payload.from)
  ) as string
  const senderId = 'wa:' + senderJid.replace('@s.whatsapp.net', '').replace('@lid', '')
  const sourceGroupId = 'wa:' + chatId
  const pushName = (data?.pushName as string | undefined) ?? null
  // Don't fetch group name per-message — WAHA NOWEB calls groupFetchAllParticipating
  // under the hood (fetches ALL groups from WhatsApp) which hits rate limits immediately
  // when messages arrive frequently. Group names are kept current by the periodic group
  // sync; the backend never lets this placeholder overwrite a real name.
  const groupName = UNNAMED_GROUP
  const timestamp = new Date((payload.timestamp as number) * 1000).toISOString()
  const mediaUrl = media!.url as string

  if (!mediaUrl) {
    logger.warn({ chatId }, 'Media URL absent — discarding')
    return
  }

  // WAHA may return media URLs with its own internal origin (e.g. http://localhost:3000)
  // rather than the configured WAHA_BASE_URL. Rewrite to always fetch via the configured base.
  let fetchUrl: string
  try {
    const parsed = new URL(mediaUrl)
    const base = new URL(config.WAHA_BASE_URL)
    parsed.protocol = base.protocol
    parsed.host = base.host
    fetchUrl = parsed.toString()
  } catch {
    logger.warn({ chatId, mediaUrl }, 'Media URL invalid — discarding')
    return
  }

  let buffer: Buffer
  try {
    const res = await fetch(fetchUrl, {
      signal: AbortSignal.timeout(30_000),
      headers: { 'x-api-key': config.WAHA_API_KEY },
    })
    if (res.status >= 500) throw new Error(`Media fetch returned ${res.status}`)
    // A 4xx (e.g. the file expired) fails the same way on every redelivery.
    if (!res.ok) {
      logger.error({ status: res.status, mediaUrl }, 'Failed to download media — discarding')
      return
    }
    const contentLength = Number(res.headers.get('content-length') ?? 0)
    if (contentLength > MAX_MEDIA_BYTES) {
      logger.warn({ chatId, contentLength }, 'Media response too large — discarding')
      return
    }
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.startsWith('image/jpeg')) {
      logger.warn({ chatId, contentType }, 'Media response is not a JPEG — discarding')
      return
    }
    buffer = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    logger.error({ err, mediaUrl }, 'Failed to download media — discarding')
    throw new RetryLater()
  }

  const photoHash = createHash('sha256').update(buffer).digest('hex')
  // Every number that receives the message derives this key, so they write one object.
  // Hashed because photo URLs are public and an old-style chat id holds a phone number;
  // the random message id keeps the hash from being reversed.
  const photoId = createHash('sha256').update(`${chatId}/${sourceMessageId}`).digest('hex')
  const key = `photos/${photoId}.jpg`

  let photoUrl: string
  try {
    photoUrl = await uploadPhoto(key, buffer)
  } catch (err) {
    logger.error({ err, key }, 'Failed to upload photo — discarding')
    throw new RetryLater()
  }

  let outcome: BeerLogOutcome
  try {
    outcome = await forwardBeerLog({
      sourceGroupId,
      groupName,
      senderId,
      timestamp,
      photoUrl,
      pushName,
      sourceMessageId,
      photoHash,
    })
    logger.info({ sourceGroupId, key, outcome }, 'Beer log forwarded')
  } catch (err) {
    logger.error({ err, sourceGroupId }, 'Failed to forward beer log')
    throw new RetryLater()
  }

  // Never delete on 'duplicate': the key is shared with the copy that won.
  if (outcome === 'revoked') {
    try {
      await deletePhoto(key)
      logger.info({ sourceMessageId, key }, 'Beer photo deleted from S3')
    } catch (err) {
      logger.error({ err, key }, 'Failed to delete photo for a revoked message')
    }
  }
}

function isHdChild(payload: Record<string, unknown>): boolean {
  const message = (payload._data as Record<string, unknown> | undefined)?.message as
    | Record<string, unknown>
    | undefined
  const contextInfo = message?.messageContextInfo as Record<string, unknown> | undefined
  const association = contextInfo?.messageAssociation as Record<string, unknown> | undefined
  return association?.associationType === 'HD_IMAGE_DUAL_UPLOAD'
}

async function handleReaction(
  body: Record<string, unknown>,
  session: string,
  logger: Logger,
): Promise<void> {
  const payload = body.payload as Record<string, unknown> | undefined
  const reaction = payload?.reaction as Record<string, unknown> | undefined
  if (!payload || !reaction) return

  const chatId = payload.from as string | undefined
  if (!chatId?.endsWith('@g.us')) return

  // `{fromMe}_{chat}_{keyId}_{participant}`: keyId is the bare id a beer log is stored under.
  const targetMessageId = (reaction.messageId as string | undefined)?.split('_')[2]
  if (!targetMessageId) {
    logger.warn({ chatId }, 'Reaction has no target message ID — ignoring')
    return
  }

  const participant = payload.participant as string | undefined
  if (!participant) {
    logger.warn({ chatId }, 'Reaction has no participant — ignoring')
    return
  }

  let phone: string | null
  if (participant.endsWith('@lid')) {
    try {
      phone = await resolveLid(session, chatId, participant)
    } catch (err) {
      logger.error({ err, chatId }, 'Failed to resolve reactor LID')
      throw new RetryLater()
    }
  } else {
    phone = participant.split('@')[0]
  }
  if (!phone) {
    logger.warn({ chatId, participant }, 'Reactor LID has no known phone number — ignoring')
    return
  }

  const emoji = (reaction.text as string | undefined) || null
  try {
    const outcome = await forwardBeerLogReaction({
      sourceGroupId: 'wa:' + chatId,
      sourceMessageId: targetMessageId,
      reactorId: 'wa:' + phone,
      emoji,
      timestamp: new Date((payload.timestamp as number) * 1000).toISOString(),
    })
    logger.debug({ chatId, targetMessageId, outcome }, 'Reaction forwarded')
  } catch (err) {
    logger.error({ err, chatId }, 'Failed to forward reaction')
    throw new RetryLater()
  }
}

// Rows hold whichever URL shape was current when the photo was logged.
function extractS3Key(photoUrl: string): string | null {
  const prefixes = [`${config.STORAGE_PUBLIC_URL.replace(/\/$/, '')}/${config.STORAGE_BUCKET}/`]
  if (config.STORAGE_CDN_URL) {
    prefixes.push(`${config.STORAGE_CDN_URL.replace(/\/$/, '')}/`)
  }
  const prefix = prefixes.find((p) => photoUrl.startsWith(p))
  return prefix ? photoUrl.slice(prefix.length) : null
}

async function handleRevokedMessage(body: Record<string, unknown>, logger: Logger): Promise<void> {
  const payload = body.payload as Record<string, unknown> | undefined
  if (!payload) return

  // WAHA NOWEB: before is null; revokedMessageId holds the raw message hash which
  // matches payload.id from the original message event (NOWEB uses the bare hash,
  // not a JID-prefixed string). Fall back to before.id for WAHA Plus/WEBJS.
  const msgId =
    (payload.revokedMessageId as string | undefined) ??
    ((payload.before as Record<string, unknown> | undefined)?.id as string | undefined)

  if (!msgId) {
    logger.warn(
      { fields: Object.keys(payload) },
      'message.revoked event has no message ID — ignoring',
    )
    return
  }

  // payload.after is the revoke itself, posted in the same chat as its target.
  const after = payload.after as Record<string, unknown> | undefined
  const afterKey = (after?._data as Record<string, unknown> | undefined)?.key as
    | Record<string, unknown>
    | undefined
  const groupJid = (after?.from ?? afterKey?.remoteJid) as string | undefined
  if (!groupJid?.endsWith('@g.us')) {
    logger.warn({ msgId }, 'message.revoked event has no group JID — ignoring')
    return
  }

  logger.info({ msgId }, 'Message revoked — checking for beer log')

  let photoUrl: string | null
  try {
    photoUrl = await forwardDeleteBeerLog(msgId, 'wa:' + groupJid)
  } catch (err) {
    logger.error({ err, msgId }, 'Failed to delete beer log for revoked message')
    throw new RetryLater()
  }

  if (!photoUrl) {
    logger.debug({ msgId }, 'Revoked message was not a beer log — nothing to delete')
    return
  }

  const key = extractS3Key(photoUrl)
  if (!key) {
    logger.error({ photoUrl }, 'Could not extract S3 key from photo URL — skipping S3 delete')
    return
  }

  try {
    await deletePhoto(key)
    logger.info({ msgId, key }, 'Beer photo deleted from S3')
  } catch (err) {
    logger.error({ err, key }, 'Failed to delete beer photo from S3 — DB record already removed')
  }
}
