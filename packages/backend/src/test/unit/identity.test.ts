import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { createIdentityHasher } from '../../lib/identity.js'
import { loggableUrl } from '../../lib/loggable-url.js'

const KEY = 'a'.repeat(32)
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

describe('createIdentityHasher', () => {
  const identity = createIdentityHasher(KEY)

  it('returns a stable 64-char hex string that differs per id', () => {
    expect(identity.hash('wa:27831234567')).toMatch(/^[0-9a-f]{64}$/)
    expect(identity.hash('wa:27831234567')).toBe(identity.hash('wa:27831234567'))
    expect(identity.hash('wa:27831234567')).not.toBe(identity.hash('wa:27831234568'))
  })

  it('cannot be computed without the key', () => {
    expect(identity.hash('wa:1')).not.toBe(sha256('wa:1'))
    expect(identity.hash('wa:1')).not.toBe(createIdentityHasher('b'.repeat(32)).hash('wa:1'))
  })

  it('converts a plain SHA-256 to the same value as hashing the original id', () => {
    expect(identity.fromLegacyHash(sha256('wa:1'))).toBe(identity.hash('wa:1'))
  })

  it('refuses a missing or short key', () => {
    expect(() => createIdentityHasher('')).toThrow('IDENTITY_HASH_KEY')
  })
})

describe('loggableUrl', () => {
  it('drops the query string and the raw group id', () => {
    expect(loggableUrl('/v1/users/search?q=%2B27831234567')).toBe('/v1/users/search')
    expect(loggableUrl('/v1/internal/groups/wa%3A27831234567-1612345678%40g.us')).toBe(
      '/v1/internal/groups/[redacted]',
    )
    expect(loggableUrl('/v1/groups/beer-crew/feed?limit=5')).toBe('/v1/groups/beer-crew/feed')
  })
})
