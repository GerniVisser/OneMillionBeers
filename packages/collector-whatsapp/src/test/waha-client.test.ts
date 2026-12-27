import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../config.js', () => ({
  config: {
    WAHA_BASE_URL: 'http://waha:3000',
    WAHA_API_KEY: 'test-api-key',
  },
}))

describe('waha-client', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('listSessions returns each session name and status', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { name: 'default', status: 'WORKING', me: { id: '27@c.us' }, config: {} },
        { name: 'backup', status: 'FAILED' },
      ],
    })
    vi.stubGlobal('fetch', fetchMock)
    const { listSessions } = await import('../waha-client.js')

    expect(await listSessions()).toEqual([
      { name: 'default', status: 'WORKING' },
      { name: 'backup', status: 'FAILED' },
    ])
    expect(fetchMock.mock.calls[0]![0]).toBe('http://waha:3000/api/sessions')
  })

  it('listSessions throws on non-2xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }))
    const { listSessions } = await import('../waha-client.js')
    await expect(listSessions()).rejects.toThrow('401')
  })

  it('listAllGroups returns groups from an array response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [{ id: '123@g.us', subject: 'Beer Crew' }],
      }),
    )
    const { listAllGroups } = await import('../waha-client.js')
    const groups = await listAllGroups('default')
    expect(groups).toHaveLength(1)
    expect(groups[0]).toEqual({ id: '123@g.us', subject: 'Beer Crew' })
  })

  it('listAllGroups returns groups from an object-map response (WAHA NOWEB)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ '123@g.us': { id: '123@g.us', subject: 'Beer Crew' } }),
      }),
    )
    const { listAllGroups } = await import('../waha-client.js')
    const groups = await listAllGroups('default')
    expect(groups).toHaveLength(1)
    expect(groups[0].subject).toBe('Beer Crew')
  })

  it('listAllGroups never uses the group id as a name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [{ id: '27831234567-1612345678@g.us' }],
      }),
    )
    const { listAllGroups } = await import('../waha-client.js')
    const [group] = await listAllGroups('default')
    expect(group.subject).toBe('WhatsApp group')
  })

  it('listAllGroups returns empty array on non-2xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    const { listAllGroups } = await import('../waha-client.js')
    expect(await listAllGroups('default')).toEqual([])
  })
})
