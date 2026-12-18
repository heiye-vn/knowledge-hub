import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, List, Space, Tag, Typography, message } from 'antd'
import { notificationApi } from '../api'
import { ApiError } from '../api/client'
import {
  NOTIFICATION_CHANGED_EVENT,
  NOTIFICATION_RECEIVED_EVENT,
  NOTIFICATION_SYNC_EVENT,
} from '../api/notification-stream'
import type { NotificationItem } from '../types'
import { formatTime } from '../utils'
import { ProfileSubNav } from '../components/ProfileSubNav'

const TYPE_LABEL: Record<string, string> = {
  like: '点赞',
  comment: '评论',
  system: '站内',
}

/** 站内通知：互动通知 + 管理员广播 */
export default function NotificationsPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState<NotificationItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const pageRef = useRef(1)
  const [loading, setLoading] = useState(false)
  const pageSize = 20

  async function load(nextPage = page) {
    setLoading(true)
    try {
      const res = await notificationApi.list(nextPage, pageSize)
      setItems(res.items)
      setTotal(res.total)
      setPage(nextPage)
      pageRef.current = nextPage
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(1)
  }, [])

  // 收到 SSE 新通知时即时插入首屏；断线重连后静默同步当前页
  useEffect(() => {
    const onReceived = (event: Event) => {
      const incoming = (event as CustomEvent<NotificationItem>).detail
      if (!incoming?.id) return
      setTotal((prev) => prev + 1)
      if (pageRef.current === 1) {
        setItems((prev) => {
          if (prev.some((row) => row.id === incoming.id)) return prev
          return [incoming, ...prev].slice(0, pageSize)
        })
      }
    }
    const onSync = () => {
      void load(pageRef.current)
    }
    window.addEventListener(NOTIFICATION_RECEIVED_EVENT, onReceived)
    window.addEventListener(NOTIFICATION_SYNC_EVENT, onSync)
    return () => {
      window.removeEventListener(NOTIFICATION_RECEIVED_EVENT, onReceived)
      window.removeEventListener(NOTIFICATION_SYNC_EVENT, onSync)
    }
  }, [])

  function notifyBadgeChanged() {
    window.dispatchEvent(new Event(NOTIFICATION_CHANGED_EVENT))
  }

  async function open(item: NotificationItem) {
    if (!item.isRead) {
      try {
        await notificationApi.markRead(item.id)
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? { ...row, isRead: true } : row)),
        )
        notifyBadgeChanged()
      } catch {
        // 已读失败不阻断跳转
      }
    }
    if (item.documentId) navigate(`/documents/${item.documentId}`)
  }

  return (
    <div className="kh-page">
      <ProfileSubNav />
      <Space style={{ marginBottom: 16 }} wrap>
        <h2 style={{ margin: 0, fontSize: 18, color: 'var(--kh-ink)' }}>消息通知</h2>
        <Button
          onClick={async () => {
            try {
              await notificationApi.markAllRead()
              setItems((prev) => prev.map((row) => ({ ...row, isRead: true })))
              notifyBadgeChanged()
              message.success('已全部标为已读')
            } catch (error) {
              message.error(error instanceof ApiError ? error.message : '操作失败')
            }
          }}
        >
          全部已读
        </Button>
      </Space>
      <List
        loading={loading}
        dataSource={items}
        pagination={{
          current: page,
          pageSize,
          total,
          onChange: (next) => void load(next),
        }}
        locale={{ emptyText: '暂无通知' }}
        renderItem={(item) => (
          <List.Item
            style={{
              cursor: item.documentId ? 'pointer' : 'default',
              background: item.isRead ? undefined : '#F3F6FB',
              paddingInline: 12,
              borderRadius: 8,
            }}
            onClick={() => void open(item)}
          >
            <List.Item.Meta
              title={
                <Space wrap>
                  {!item.isRead ? <Tag color="green">未读</Tag> : null}
                  <Tag>{TYPE_LABEL[item.type] || item.type}</Tag>
                  <span>{item.title}</span>
                </Space>
              }
              description={
                <div>
                  {item.content ? <div>{item.content}</div> : null}
                  <Typography.Text type="secondary">
                    {item.senderName ? `${item.senderName} · ` : ''}
                    {formatTime(item.createdAt)}
                  </Typography.Text>
                </div>
              }
            />
          </List.Item>
        )}
      />
    </div>
  )
}
