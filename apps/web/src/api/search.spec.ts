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

describe('searchApi.search', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('localStorage', new MemoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('发送 query 字段到 POST /search/documents 并解包 hits 结构', async () => {
    const payload = {
      total: 1,
      page: 1,
      pageSize: 10,
      hits: [
        {
          id: '101',
          title: '架构设计指南',
          summary: '系统架构说明',
          snippet: '正文前 200 字<em>架构</em>',
          highlight: { title: ['<em>架构</em>设计指南'], content: ['正文前 200 字<em>架构</em>'] },
          score: 1.5,
          status: 1,
          tags: ['架构', '后端'],
          categoryId: '1',
          authorId: 'u1',
          teamId: null,
          isPublic: true,
          publishTime: '2026-12-01T00:00:00.000Z',
        },
      ],
    }

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 200, message: 'success', data: payload }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { searchApi } = await import('./index')
    const res = await searchApi.search({
      query: '架构',
      page: 1,
      pageSize: 10,
      categoryId: '1',
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/search/documents')
    expect(init.method).toBe('POST')

    const sentBody = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(sentBody).toEqual({
      query: '架构',
      page: 1,
      pageSize: 10,
      categoryId: '1',
    })
    expect('keyword' in sentBody).toBe(false)
    expect(res).toEqual(payload)
  })
})

