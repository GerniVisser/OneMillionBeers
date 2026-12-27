import { createHash, createHmac } from 'node:crypto'

/**
 * Turns platform ids (phone numbers, group ids) into the only form that is stored.
 *
 * Keyed because phone numbers are few enough to hash them all: anyone holding a plain
 * SHA-256 can recover the number. Without the key, that search is not possible.
 */
export interface IdentityHasher {
  hash(id: string): string
  /** Keys a plain SHA-256 stored before the key existed. Equals hash() of the original id. */
  fromLegacyHash(sha256Hex: string): string
}

export function createIdentityHasher(key: string): IdentityHasher {
  if (key.length < 32) throw new Error('IDENTITY_HASH_KEY must be at least 32 characters')

  const fromLegacyHash = (sha256Hex: string) =>
    createHmac('sha256', key).update(sha256Hex).digest('hex')

  return {
    fromLegacyHash,
    hash: (id) => fromLegacyHash(createHash('sha256').update(id).digest('hex')),
  }
}
