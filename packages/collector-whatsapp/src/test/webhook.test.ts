import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { pino } from 'pino'

import { maskLogFields } from '../mask-phones.js'

const mockUploadPhoto = vi.fn()
const mockDeletePhoto = vi.fn()
const mockForwardBeerLog = vi.fn()
const mockForwardDeleteBeerLog = vi.fn()
const mockForwardBeerLogReaction = vi.fn()
const mockHandleSessionStatusChange = vi.fn()
const mockGetGroupName = vi.fn()
const mockSyncGroup = vi.fn()
const mockGetGroupParticipants = vi.fn()

vi.mock('@omb/collector-core', () => ({
  uploadPhoto: mockUploadPhoto,
  deletePhoto: mockDeletePhoto,
  forwardBeerLog: mockForwardBeerLog,
  forwardDeleteBeerLog: mockForwardDeleteBeerLog,
  forwardBeerLogReaction: mockForwardBeerLogReaction,
  coreConfig: { LOG_LEVEL: 'silent' },
}))
vi.mock('../session-monitor.js', () => ({
  handleSessionStatusChange: mockHandleSessionStatusChange,
}))
vi.mock('../waha-client.js', () => ({
  getGroupName: mockGetGroupName,
  getGroupParticipants: mockGetGroupParticipants,
}))
vi.mock('../group-sync.js', () => ({ syncGroup: mockSyncGroup }))
vi.mock('../config.js', () => ({
  config: {
    WAHA_BASE_URL: 'http://waha:3000',
    WAHA_API_KEY: 'test-key',
    STORAGE_PUBLIC_URL: 'https://s3.example.com',
    STORAGE_BUCKET: 'omb-bucket',
    STORAGE_CDN_URL: 'https://img.example.com',
  },
}))

const logger = pino({ level: 'silent' })

const PHOTO_KEY = `photos/${createHash('sha256').update('120363XXXX@g.us/MSGID123').digest('hex')}.jpg`

function mockImageFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: (h: string) => (h === 'content-type' ? 'image/jpeg' : null) },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }),
  )
}

function makeImagePayload(overrides?: Record<string, unknown>) {
  return {
    event: 'message',
    session: 'default',
    payload: {
      id: 'MSGID123',
      timestamp: 1742306400,
      from: '1234567890@s.whatsapp.net',
      fromMe: false,
      to: '120363XXXX@g.us',
      participant: '1234567890@s.whatsapp.net',
      body: '',
      hasMedia: true,
      media: {
        mimetype: 'image/jpeg',
        filename: 'photo.jpg',
        url: 'http://waha:3000/api/files/fake',
      },
      chatId: '120363XXXX@g.us',
      _data: { key: { id: 'MSGID123' } },
      ...overrides,
    },
  }
}

describe('webhook', () => {
  beforeEach(() => {
    vi.resetModules()
    mockUploadPhoto.mockReset()
    mockDeletePhoto.mockReset()
    mockForwardBeerLog.mockReset()
    mockForwardDeleteBeerLog.mockReset()
    mockHandleSessionStatusChange.mockReset()
    mockGetGroupName.mockReset()
    mockSyncGroup.mockReset()
    mockSyncGroup.mockResolvedValue(undefined)
    mockGetGroupName.mockResolvedValue('Beer Crew')
    mockUploadPhoto.mockResolvedValue(
      'https://s3.example.com/omb-bucket/photos/120363XXXX/MSGID123.jpg',
    )
    mockForwardBeerLog.mockResolvedValue('created')
    mockDeletePhoto.mockResolvedValue(undefined)
    mockForwardDeleteBeerLog.mockResolvedValue(null)
    mockForwardBeerLogReaction.mockReset()
    mockForwardBeerLogReaction.mockResolvedValue('stored')
    mockGetGroupParticipants.mockReset()
    mockGetGroupParticipants.mockResolvedValue([])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('processes valid image message and calls uploadPhoto + forwardBeerLog', async () => {
    mockImageFetch()
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(makeImagePayload(), logger)

    expect(mockUploadPhoto).toHaveBeenCalledOnce()
    const [key] = mockUploadPhoto.mock.calls[0]!
    expect(key).toBe(PHOTO_KEY)

    expect(mockForwardBeerLog).toHaveBeenCalledOnce()
    const [beerLog] = mockForwardBeerLog.mock.calls[0]!
    expect(beerLog.sourceGroupId).toBe('wa:120363XXXX@g.us')
    expect(beerLog.senderId).toBe('wa:1234567890')
    expect(beerLog.timestamp).toBe(new Date(1742306400 * 1000).toISOString())
    expect(beerLog.sourceMessageId).toBe('MSGID123')
    expect(beerLog.photoHash).toMatch(/^[0-9a-f]{64}$/) // SHA-256 hex
  })

  it('names the S3 object after the message, not after who received it', async () => {
    mockImageFetch()
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(
      makeImagePayload({ id: 'false_120363XXXX@g.us_MSGID123_27821234567@lid' }),
      logger,
    )

    const [key] = mockUploadPhoto.mock.calls[0]!
    expect(key).toBe(PHOTO_KEY)
    const [beerLog] = mockForwardBeerLog.mock.calls[0]!
    expect(beerLog.sourceMessageId).toBe('MSGID123')
  })

  it('sends and logs nothing public that holds a phone number from an old-style group id', async () => {
    mockImageFetch()
    const lines: string[] = []
    const captured = pino(
      { level: 'debug', formatters: { log: maskLogFields } },
      { write: (line: string) => void lines.push(line) },
    )
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(
      makeImagePayload({
        chatId: '27831234567-1612345678@g.us',
        participant: '27821112222@s.whatsapp.net',
        id: 'false_27831234567-1612345678@g.us_MSGID9_27821112222@c.us',
        _data: {},
      }),
      captured,
    )

    expect(mockUploadPhoto.mock.calls[0]![0]).toMatch(/^photos\/[0-9a-f]{64}\.jpg$/)
    const [beerLog] = mockForwardBeerLog.mock.calls[0]!
    expect(beerLog.groupName).toBe('WhatsApp group')
    expect(beerLog.sourceMessageId).toBe('MSGID9')
    expect(lines.join('')).toContain('Beer log forwarded')
    expect(lines.join('')).not.toMatch(/27831234567|27821112222/)
  })

  it('deletes the object it just uploaded when the backend reports the message was revoked', async () => {
    mockImageFetch()
    mockForwardBeerLog.mockResolvedValue('revoked')
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(makeImagePayload(), logger)

    expect(mockDeletePhoto).toHaveBeenCalledWith(PHOTO_KEY)
  })

  it('leaves the object alone when the backend reports a duplicate', async () => {
    mockImageFetch()
    mockForwardBeerLog.mockResolvedValue('duplicate')
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(makeImagePayload(), logger)

    expect(mockDeletePhoto).not.toHaveBeenCalled()
  })

  it("still logs a message when the other number's copy fails while both are in flight", async () => {
    mockImageFetch()
    mockForwardBeerLog
      .mockRejectedValueOnce(new Error('backend error'))
      .mockResolvedValueOnce('created')
    const { handleWebhookEvent } = await import('../webhook.js')
    await Promise.allSettled([
      handleWebhookEvent(
        makeImagePayload({ id: 'false_120363XXXX@g.us_MSGID123_27821111111@lid' }),
        logger,
      ),
      handleWebhookEvent(
        makeImagePayload({ id: 'false_120363XXXX@g.us_MSGID123_27822222222@lid' }),
        logger,
      ),
    ])

    expect(mockForwardBeerLog).toHaveBeenCalledTimes(2)
    expect(mockForwardBeerLog.mock.calls[1]![0].sourceMessageId).toBe('MSGID123')
  })

  it('names the number that delivered a message in its logs', async () => {
    mockImageFetch()
    mockForwardDeleteBeerLog.mockResolvedValue(null)
    const lines: Array<Record<string, unknown>> = []
    const capture = pino(
      { level: 'info' },
      { write: (line: string) => lines.push(JSON.parse(line)) },
    )
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent({ ...makeImagePayload(), session: 'backup' }, capture)
    await handleWebhookEvent(
      {
        event: 'message.revoked',
        session: 'backup',
        payload: { revokedMessageId: 'MSGID123', after: { from: '120363XXXX@g.us' } },
      },
      capture,
    )

    const forwarded = lines.find((l) => l.msg === 'Beer log forwarded')
    const revoked = lines.find((l) => l.msg === 'Message revoked — checking for beer log')
    expect(forwarded?.session).toBe('backup')
    expect(revoked?.session).toBe('backup')
  })

  it('dispatches session.status event to handleSessionStatusChange', async () => {
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(
      { event: 'session.status', session: 'backup', payload: { status: 'SCAN_QR_CODE' } },
      logger,
    )
    expect(mockHandleSessionStatusChange).toHaveBeenCalledWith('backup', 'SCAN_QR_CODE', logger)
  })

  it('ignores message with hasMedia=false', async () => {
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(makeImagePayload({ hasMedia: false }), logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('ignores message with non-image mimetype', async () => {
    const { handleWebhookEvent } = await import('../webhook.js')
    const body = makeImagePayload()
    ;(body.payload as Record<string, unknown>).media = {
      mimetype: 'video/mp4',
      url: 'http://waha:3000/api/files/fake',
    }
    await handleWebhookEvent(body, logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  // WhatsApp re-encodes every photo message to JPEG, so anything else is not a
  // beer photo. Stickers arrive as image/webp and used to be logged as beers.
  it('ignores a sticker (image/webp)', async () => {
    mockImageFetch()
    const { handleWebhookEvent } = await import('../webhook.js')
    const body = makeImagePayload()
    ;(body.payload as Record<string, unknown>).media = {
      mimetype: 'image/webp',
      url: 'http://waha:3000/api/files/sticker.webp',
    }
    await handleWebhookEvent(body, logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('ignores the HD copy of a photo sent as an HD dual upload', async () => {
    mockImageFetch()
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(
      makeImagePayload({
        id: 'HDCHILD456',
        _data: {
          key: { id: 'HDCHILD456' },
          message: {
            messageContextInfo: {
              messageAssociation: {
                associationType: 'HD_IMAGE_DUAL_UPLOAD',
                parentMessageKey: { remoteJid: '120363XXXX@g.us', id: 'MSGID123' },
              },
            },
          },
        },
      }),
      logger,
    )
    expect(mockUploadPhoto).not.toHaveBeenCalled()
    expect(mockForwardBeerLog).not.toHaveBeenCalled()
  })

  it('ignores a non-JPEG image', async () => {
    mockImageFetch()
    const { handleWebhookEvent } = await import('../webhook.js')
    const body = makeImagePayload()
    ;(body.payload as Record<string, unknown>).media = {
      mimetype: 'image/png',
      url: 'http://waha:3000/api/files/screenshot.png',
    }
    await handleWebhookEvent(body, logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('ignores private chat messages (chatId ends in @s.whatsapp.net)', async () => {
    const { handleWebhookEvent } = await import('../webhook.js')
    const body = makeImagePayload({ chatId: '1234567890@s.whatsapp.net' })
    await handleWebhookEvent(body, logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('asks for redelivery when the photo cannot be uploaded', async () => {
    mockImageFetch()
    mockUploadPhoto.mockRejectedValue(new Error('S3 error'))
    const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
    await expect(handleWebhookEvent(makeImagePayload(), logger)).rejects.toBeInstanceOf(RetryLater)
    expect(mockForwardBeerLog).not.toHaveBeenCalled()
  })

  it('asks for redelivery when the backend cannot store the beer', async () => {
    mockImageFetch()
    mockForwardBeerLog.mockRejectedValue(new Error('backend error'))
    const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
    await expect(handleWebhookEvent(makeImagePayload(), logger)).rejects.toBeInstanceOf(RetryLater)
  })

  it('does not ask for redelivery when WAHA no longer has the media', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    const { handleWebhookEvent } = await import('../webhook.js')
    await expect(handleWebhookEvent(makeImagePayload(), logger)).resolves.toBeUndefined()
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('asks for redelivery when WAHA fails to serve the media', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }))
    const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
    await expect(handleWebhookEvent(makeImagePayload(), logger)).rejects.toBeInstanceOf(RetryLater)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('asks for redelivery when the media download times out', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')))
    const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
    await expect(handleWebhookEvent(makeImagePayload(), logger)).rejects.toBeInstanceOf(RetryLater)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it.each(['default', 'backup'])('syncs a group the moment %s joins it', async (session) => {
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(
      {
        event: 'group.v2.join',
        session,
        payload: { group: { id: '120363XXXX@g.us', subject: 'Beer Crew' } },
      },
      logger,
    )
    expect(mockSyncGroup).toHaveBeenCalledWith(session, '120363XXXX@g.us', 'Beer Crew', logger)
  })

  it('ignores unknown event types without throwing', async () => {
    const { handleWebhookEvent } = await import('../webhook.js')
    await expect(
      handleWebhookEvent({ event: 'some.unknown.event' }, logger),
    ).resolves.toBeUndefined()
    expect(mockUploadPhoto).not.toHaveBeenCalled()
    expect(mockHandleSessionStatusChange).not.toHaveBeenCalled()
  })

  it('rewrites media URL origin to WAHA_BASE_URL before fetching', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(8),
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = makeImagePayload()
    ;(body.payload as Record<string, unknown>).media = {
      mimetype: 'image/jpeg',
      url: 'http://localhost:3000/api/files/default/abc123.jpeg',
    }
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(body, logger)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://waha:3000/api/files/default/abc123.jpeg',
      expect.anything(),
    )
  })

  it('discards when media URL is absent', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const body = makeImagePayload()
    ;(body.payload as Record<string, unknown>).media = { mimetype: 'image/jpeg' }
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(body, logger)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('discards when Content-Length exceeds 20 MB', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: {
          get: (h: string) => (h === 'content-length' ? String(21 * 1024 * 1024) : 'image/jpeg'),
        },
        arrayBuffer: async () => {
          throw new Error('should not be called')
        },
      }),
    )
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(makeImagePayload(), logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  it('discards when response Content-Type is not image/jpeg', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: (h: string) => (h === 'content-type' ? 'application/octet-stream' : null) },
        arrayBuffer: async () => {
          throw new Error('should not be called')
        },
      }),
    )
    const { handleWebhookEvent } = await import('../webhook.js')
    await handleWebhookEvent(makeImagePayload(), logger)
    expect(mockUploadPhoto).not.toHaveBeenCalled()
  })

  describe('message.revoked', () => {
    // WAHA NOWEB: before is null; revokedMessageId is the bare message hash
    // (same value as payload.id in the original message event)
    function makeRevokedPayload(revokedMessageId = 'MSGID123') {
      return {
        event: 'message.revoked',
        session: 'default',
        payload: {
          revokedMessageId,
          before: null,
          after: {
            id: `false_120363XXXX@g.us_${revokedMessageId}`,
            type: 'revoked',
            from: '120363XXXX@g.us',
          },
        },
      }
    }

    it('uses revokedMessageId to look up the beer log (WAHA NOWEB — before is null)', async () => {
      mockForwardDeleteBeerLog.mockResolvedValue(
        'https://s3.example.com/omb-bucket/photos/120363XXXX/MSGID123.jpg',
      )
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeRevokedPayload(), logger)

      expect(mockForwardDeleteBeerLog).toHaveBeenCalledWith('MSGID123', 'wa:120363XXXX@g.us')
      expect(mockDeletePhoto).toHaveBeenCalledWith('photos/120363XXXX/MSGID123.jpg')
    })

    it('deletes the photo of a beer log whose URL is on the CDN', async () => {
      mockForwardDeleteBeerLog.mockResolvedValue(
        'https://img.example.com/photos/120363XXXX/MSGID123.jpg',
      )
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeRevokedPayload(), logger)

      expect(mockDeletePhoto).toHaveBeenCalledWith('photos/120363XXXX/MSGID123.jpg')
    })

    it('does not delete anything when the photo URL matches no known storage URL', async () => {
      mockForwardDeleteBeerLog.mockResolvedValue(
        'https://elsewhere.example.com/photos/120363XXXX/MSGID123.jpg',
      )
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeRevokedPayload(), logger)

      expect(mockDeletePhoto).not.toHaveBeenCalled()
    })

    it('falls back to before.id when revokedMessageId is absent (WAHA Plus/WEBJS)', async () => {
      mockForwardDeleteBeerLog.mockResolvedValue(
        'https://s3.example.com/omb-bucket/photos/120363XXXX/MSGID123.jpg',
      )
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        {
          event: 'message.revoked',
          payload: {
            before: { id: 'MSGID123' },
            after: { id: 'MSGID123', from: '120363XXXX@g.us' },
          },
        },
        logger,
      )

      expect(mockForwardDeleteBeerLog).toHaveBeenCalledWith('MSGID123', 'wa:120363XXXX@g.us')
    })

    it('falls back to after._data.key.remoteJid for the group', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        {
          event: 'message.revoked',
          payload: {
            revokedMessageId: 'MSGID123',
            before: null,
            after: { _data: { key: { remoteJid: '120363XXXX@g.us' } } },
          },
        },
        logger,
      )

      expect(mockForwardDeleteBeerLog).toHaveBeenCalledWith('MSGID123', 'wa:120363XXXX@g.us')
    })

    it('ignores a revoke with no resolvable group', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        { event: 'message.revoked', payload: { revokedMessageId: 'MSGID123', after: {} } },
        logger,
      )

      expect(mockForwardDeleteBeerLog).not.toHaveBeenCalled()
    })

    it('does not call deletePhoto when forwardDeleteBeerLog returns null (not a beer log)', async () => {
      mockForwardDeleteBeerLog.mockResolvedValue(null)
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeRevokedPayload(), logger)

      expect(mockForwardDeleteBeerLog).toHaveBeenCalledOnce()
      expect(mockDeletePhoto).not.toHaveBeenCalled()
    })

    it('asks for redelivery when the backend cannot record the revoke', async () => {
      mockForwardDeleteBeerLog.mockRejectedValue(new Error('network error'))
      const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
      await expect(handleWebhookEvent(makeRevokedPayload(), logger)).rejects.toBeInstanceOf(
        RetryLater,
      )
      expect(mockDeletePhoto).not.toHaveBeenCalled()
    })

    it('does not throw when deletePhoto rejects — DB record already removed', async () => {
      mockForwardDeleteBeerLog.mockResolvedValue(
        'https://s3.example.com/omb-bucket/photos/120363XXXX/MSGID123.jpg',
      )
      mockDeletePhoto.mockRejectedValue(new Error('S3 error'))
      const { handleWebhookEvent } = await import('../webhook.js')
      await expect(handleWebhookEvent(makeRevokedPayload(), logger)).resolves.toBeUndefined()
    })

    it('ignores event when neither revokedMessageId nor before.id is present', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        {
          event: 'message.revoked',
          payload: { before: null, after: { from: '120363XXXX@g.us' } },
        },
        logger,
      )
      expect(mockForwardDeleteBeerLog).not.toHaveBeenCalled()
    })
  })

  describe('message.reaction', () => {
    function makeReactionPayload(overrides?: Record<string, unknown>) {
      return {
        event: 'message.reaction',
        session: 'default',
        payload: {
          id: 'false_120363XXXX@g.us_REACTID_189468321554607@lid',
          timestamp: 1742306500,
          from: '120363XXXX@g.us',
          fromMe: false,
          participant: '189468321554607@lid',
          reaction: {
            text: '🍻',
            messageId: 'false_120363XXXX@g.us_MSGID123_101593877881022@lid',
          },
          ...overrides,
        },
      }
    }

    it('forwards the reaction with the reactor phone from the group participants', async () => {
      mockGetGroupParticipants.mockResolvedValue([
        { id: '189468321554607@lid', pn: '27831234567@c.us' },
      ])
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeReactionPayload(), logger)

      expect(mockGetGroupParticipants).toHaveBeenCalledWith('default', '120363XXXX@g.us')
      expect(mockForwardBeerLogReaction).toHaveBeenCalledWith({
        sourceGroupId: 'wa:120363XXXX@g.us',
        sourceMessageId: 'MSGID123',
        reactorId: 'wa:27831234567',
        emoji: '🍻',
        timestamp: new Date(1742306500 * 1000).toISOString(),
      })
    })

    it('resolves the reactor from a message they sent, without asking WAHA', async () => {
      mockImageFetch()
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        makeImagePayload({
          participant: '189468321554607@lid',
          _data: { key: { id: 'MSGID123', participantAlt: '27831234567@s.whatsapp.net' } },
        }),
        logger,
      )
      await handleWebhookEvent(makeReactionPayload(), logger)

      expect(mockGetGroupParticipants).not.toHaveBeenCalled()
      expect(mockForwardBeerLogReaction.mock.calls[0]![0].reactorId).toBe('wa:27831234567')
    })

    it('learns the reactor from a text message too', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        makeImagePayload({
          hasMedia: false,
          media: null,
          participant: '189468321554607@lid',
          _data: { key: { id: 'TEXT1', participantAlt: '27831234567@s.whatsapp.net' } },
        }),
        logger,
      )
      await handleWebhookEvent(makeReactionPayload(), logger)

      expect(mockForwardBeerLogReaction.mock.calls[0]![0].reactorId).toBe('wa:27831234567')
    })

    it('uses a phone JID participant as is', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        makeReactionPayload({ participant: '27831234567@s.whatsapp.net' }),
        logger,
      )
      expect(mockGetGroupParticipants).not.toHaveBeenCalled()
      expect(mockForwardBeerLogReaction.mock.calls[0]![0].reactorId).toBe('wa:27831234567')
    })

    it('sends a null emoji when the reaction is removed', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(
        makeReactionPayload({
          participant: '27831234567@s.whatsapp.net',
          reaction: { text: '', messageId: 'false_120363XXXX@g.us_MSGID123_1@lid' },
        }),
        logger,
      )
      expect(mockForwardBeerLogReaction.mock.calls[0]![0].emoji).toBeNull()
    })

    it('ignores a reaction outside a group', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeReactionPayload({ from: '27831234567@s.whatsapp.net' }), logger)
      expect(mockForwardBeerLogReaction).not.toHaveBeenCalled()
    })

    it('ignores a reactor whose LID no source knows', async () => {
      const { handleWebhookEvent } = await import('../webhook.js')
      await handleWebhookEvent(makeReactionPayload(), logger)
      expect(mockForwardBeerLogReaction).not.toHaveBeenCalled()
    })

    it('asks for redelivery when WAHA cannot list the participants', async () => {
      mockGetGroupParticipants.mockRejectedValue(new Error('WAHA down'))
      const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
      await expect(handleWebhookEvent(makeReactionPayload(), logger)).rejects.toBeInstanceOf(
        RetryLater,
      )
    })

    it('asks for redelivery when the backend cannot store the reaction', async () => {
      mockForwardBeerLogReaction.mockRejectedValue(new Error('network error'))
      const { handleWebhookEvent, RetryLater } = await import('../webhook.js')
      await expect(
        handleWebhookEvent(
          makeReactionPayload({ participant: '27831234567@s.whatsapp.net' }),
          logger,
        ),
      ).rejects.toBeInstanceOf(RetryLater)
    })
  })
})
