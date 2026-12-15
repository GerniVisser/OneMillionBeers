import { describe, expect, it, vi } from 'vitest'
import { deferred } from './deferred'

describe('deferred', () => {
  it('resolves to the value when the request succeeds', async () => {
    await expect(deferred(Promise.resolve({ days: [1] }), { days: [] })).resolves.toEqual({
      days: [1],
    })
  })

  it('resolves to the fallback when the request fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      deferred(Promise.reject(new Error('Rate limit exceeded')), { days: [] }),
    ).resolves.toEqual({ days: [] })
  })

  it('leaves no unhandled rejection when nobody awaits the result', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      deferred(Promise.reject(new Error('boom')), [])
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
