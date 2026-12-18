import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseSseFrame, subscribeNotifications } from './notification-stream'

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

function makeSseStream(chunks: string[]) {
  const encoder = new TextEncoder()
  let index = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]))
      } else {
        controller.close()
      }
    },
  })
}

describe('notification-stream', () => {
  beforeEach(() => {
    vi.resetModules()
    const storage = new MemoryStorage()
    storage.setItem('kh_access_token', 'test-token')
    storage.setItem('kh_user', JSON.stringify({ userId: '100', username: 'u1' }))
    vi.stubGlobal('localStorage', storage)
    if (typeof window === 'undefined') {
      const target = new EventTarget()
      vi.stubGlobal('window', {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      })
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('parseSseFrame 忽略心跳注释帧并正确解析事件名与数据', () => {
    expect(parseSseFrame(': ping')).toBeNull()
    expect(
      parseSseFrame('event: snapshot\ndata: {"unreadCount":2}'),
    ).toEqual({
      event: 'snapshot',
      data: '{"unreadCount":2}',
    })
  })

  it('subscribeNotifications 通过 Authorization 头建连并按跨分片流依次分发事件', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        makeSseStream([
          'event: snapshot\ndata: {"unreadCount":1}\n\n: ping\n\nevent: noti',
          'fication\ndata: {"notification":{"id":"9","userId":"100","type":"system","title":"公告","isRead":false,"createdAt":"2026-12-18T00:00:00.000Z"}}\n\nevent: unread\ndata: {"unreadCount":0}\n\n',
        ]),
        {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const onSnapshot = vi.fn()
    const onNotification = vi.fn()
    const onUnread = vi.fn()

    const stop = subscribeNotifications({
      onSnapshot,
      onNotification,
      onUnread,
    })

    await vi.waitFor(() => {
      expect(onUnread).toHaveBeenCalledWith(0)
    })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/notifications/stream')
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-token',
    )
    expect(onSnapshot).toHaveBeenCalledWith(1, false)
    expect(onNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: '9', title: '公告' }),
    )

    stop()
  })
})
