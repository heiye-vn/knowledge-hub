import { getAccessToken } from '../auth'
import type { NotificationItem } from '../types'
import { API_BASE, fetchWithAuthRefresh } from './client'

export const NOTIFICATION_RECEIVED_EVENT = 'kh:notification-received'
export const NOTIFICATION_CHANGED_EVENT = 'kh:notifications-changed'
export const NOTIFICATION_SYNC_EVENT = 'kh:notifications-sync'

const INITIAL_RETRY_MS = 1_000
const MAX_RETRY_MS = 30_000

export interface NotificationStreamHandlers {
  onSnapshot: (unreadCount: number, isReconnect: boolean) => void
  onNotification: (notification: NotificationItem) => void
  onUnread: (unreadCount: number) => void
}

export interface ParsedSseEvent {
  event: string
  data: string
}

/** 解析单帧 SSE 文本；注释帧（: ping）或无 data 帧返回 null */
export function parseSseFrame(rawFrame: string): ParsedSseEvent | null {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of rawFrame.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const sep = line.indexOf(':')
    const field = sep === -1 ? line : line.slice(0, sep)
    let value = sep === -1 ? '' : line.slice(sep + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') dataLines.push(value)
  }
  if (!dataLines.length) return null
  return { event, data: dataLines.join('\n') }
}

/**
 * 订阅站内通知 SSE 流（GET /notifications/stream）。
 *
 * - 通过 Authorization 请求头鉴权并复用 fetchWithAuthRefresh（避免 Token 暴露在 URL）；
 * - 断线按指数退避自动重连（1s → 30s），切回前台标签页或网络恢复时立即重连；
 * - 401/403（刷新仍失败）停止重连，避免登出后空转请求。
 */
export function subscribeNotifications(
  handlers: NotificationStreamHandlers,
): () => void {
  let disposed = false
  let hasConnectedOnce = false
  let retryDelay = INITIAL_RETRY_MS
  let retryTimer: number | null = null
  let activeController: AbortController | null = null

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const dispatchFrame = (frame: ParsedSseEvent) => {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(frame.data) as Record<string, unknown>
    } catch {
      return
    }
    if (frame.event === 'snapshot' && typeof parsed.unreadCount === 'number') {
      handlers.onSnapshot(parsed.unreadCount, hasConnectedOnce)
      hasConnectedOnce = true
      return
    }
    if (frame.event === 'unread' && typeof parsed.unreadCount === 'number') {
      handlers.onUnread(parsed.unreadCount)
      return
    }
    if (
      frame.event === 'notification' &&
      parsed.notification &&
      typeof parsed.notification === 'object'
    ) {
      handlers.onNotification(parsed.notification as NotificationItem)
    }
  }

  const scheduleReconnect = () => {
    if (disposed) return
    clearRetryTimer()
    const delay = retryDelay
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS)
    retryTimer = window.setTimeout(() => {
      retryTimer = null
      void connect()
    }, delay)
  }

  const connect = async () => {
    if (disposed) return
    const token = getAccessToken()
    if (!token) return

    const controller = new AbortController()
    activeController = controller

    try {
      const response = await fetchWithAuthRefresh(
        `${API_BASE}/notifications/stream`,
        {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${token}`,
          },
          cache: 'no-store',
          signal: controller.signal,
        },
      )

      if (disposed || controller.signal.aborted) return

      if (response.status === 401 || response.status === 403) {
        return
      }
      if (!response.ok || !response.body) {
        scheduleReconnect()
        return
      }

      retryDelay = INITIAL_RETRY_MS
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (!disposed && !controller.signal.aborted) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const rawFrame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const parsed = parseSseFrame(rawFrame)
          if (parsed) dispatchFrame(parsed)
          boundary = buffer.indexOf('\n\n')
        }
      }
    } catch {
      if (disposed || controller.signal.aborted) return
    } finally {
      if (activeController === controller) {
        activeController = null
      }
    }

    if (!disposed) {
      scheduleReconnect()
    }
  }

  const triggerImmediateReconnect = () => {
    if (disposed || retryTimer === null) return
    clearRetryTimer()
    retryDelay = INITIAL_RETRY_MS
    void connect()
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      triggerImmediateReconnect()
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  window.addEventListener('online', triggerImmediateReconnect)

  void connect()

  return () => {
    disposed = true
    clearRetryTimer()
    activeController?.abort()
    activeController = null
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    window.removeEventListener('online', triggerImmediateReconnect)
  }
}
