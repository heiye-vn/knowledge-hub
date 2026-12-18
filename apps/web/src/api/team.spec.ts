import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>()

  get length() {
    return this.store.size
  }

  clear() {
    this.store.clear()
  }

  getItem(key: string) {
    return this.store.get(key) ?? null
  }

  key(index: number) {
    return [...this.store.keys()][index] ?? null
  }

  removeItem(key: string) {
    this.store.delete(key)
  }

  setItem(key: string, value: string) {
    this.store.set(key, value)
  }
}

describe('teamApi 成员增删契约', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('localStorage', new MemoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('addMembers 按 TeamMembersDto 发送 { userIds } 到 POST /teams/:id/members', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 201, message: 'success', data: { added: 1 } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { teamApi } = await import('./index')
    await teamApi.addMembers('8001', ['1001'])

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/teams/8001/members')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ userIds: ['1001'] })
  })

  it('removeMembers 按 TeamMembersDto 发送 { userIds } 到 DELETE /teams/:id/members', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 200, message: 'success', data: { removed: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { teamApi } = await import('./index')
    await teamApi.removeMembers('8001', ['1001'])

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/teams/8001/members')
    expect(init.method).toBe('DELETE')
    expect(JSON.parse(String(init.body))).toEqual({ userIds: ['1001'] })
  })
})
