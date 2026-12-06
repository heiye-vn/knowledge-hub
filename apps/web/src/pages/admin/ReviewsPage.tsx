import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Button,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  message,
} from 'antd'
import { documentApi } from '../../api'
import { ApiError } from '../../api/client'
import type { ReviewTask } from '../../types'
import { formatTime } from '../../utils'

export default function ReviewsPage() {
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>(
    'pending',
  )
  const [items, setItems] = useState<ReviewTask[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [task, setTask] = useState<ReviewTask | null>(null)
  const [action, setAction] = useState<'approve' | 'reject'>('approve')
  const [comment, setComment] = useState('')

  async function load(nextPage = page) {
    setLoading(true)
    try {
      const res = await documentApi.reviewTasks({
        status,
        page: nextPage,
        pageSize: 10,
      })
      setItems(res.items)
      setTotal(res.total)
      setPage(nextPage)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(1)
  }, [status])

  return (
    <div className="kh-page">
      <Space style={{ marginBottom: 16 }}>
        <Select
          value={status}
          style={{ width: 160 }}
          onChange={setStatus}
          options={[
            { value: 'pending', label: '待审核' },
            { value: 'approved', label: '已通过' },
            { value: 'rejected', label: '已驳回' },
          ]}
        />
        <Button onClick={() => void load(1)}>刷新</Button>
      </Space>
      <Table
        rowKey="id"
        loading={loading}
        dataSource={items}
        scroll={{ x: 'max-content' }}
        pagination={{
          current: page,
          pageSize: 10,
          total,
          onChange: (p) => void load(p),
        }}
        columns={[
          {
            title: '文档',
            dataIndex: 'documentTitle',
            ellipsis: true,
            render: (_: unknown, row: ReviewTask) => {
              const title = row.documentTitle || row.documentId
              if (row.documentDeleted) {
                return (
                  <Space size={6}>
                    <span style={{ color: '#8c8c8c' }}>{title}</span>
                    <Tag style={{ marginInlineEnd: 0 }}>已删除</Tag>
                  </Space>
                )
              }
              return (
                <Space size={6}>
                  <Link to={`/documents/${row.documentId}`}>{title}</Link>
                  {row.unassigned && (
                    <Tooltip title="暂无匹配审核范围的启用审核员，建议由管理员处理或补充审核范围">
                      <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                        无匹配审核人
                      </Tag>
                    </Tooltip>
                  )}
                </Space>
              )
            },
          },
          {
            title: '团队',
            dataIndex: 'teamName',
            width: 120,
            ellipsis: true,
            render: (v?: string | null) => v || '-',
          },
          {
            title: '分类',
            dataIndex: 'categoryName',
            width: 120,
            ellipsis: true,
            render: (v?: string | null) => v || '-',
          },
          {
            title: '作者',
            dataIndex: 'authorName',
            width: 110,
            ellipsis: true,
            render: (v?: string | null) => v || '-',
          },
          {
            title: '审核状态',
            dataIndex: 'reviewResult',
            width: 100,
            render: (v: number | null) =>
              v == null ? (
                <Tag color="processing">待审</Tag>
              ) : v === 1 ? (
                <Tag color="success">通过</Tag>
              ) : v === 3 ? (
                <Tag>已撤回</Tag>
              ) : (
                <Tag color="error">驳回</Tag>
              ),
          },
          {
            title: '审核意见',
            dataIndex: 'reviewComment',
            ellipsis: true,
            render: (v?: string | null) => v || '-',
          },
          {
            title: '提交时间',
            dataIndex: 'createdAt',
            width: 156,
            render: formatTime,
          },
          {
            title: '操作',
            width: 120,
            render: (_: unknown, row: ReviewTask) => {
              if (row.reviewResult != null) return '-'
              if (row.documentDeleted) {
                return <span style={{ color: '#8c8c8c' }}>文档已删</span>
              }
              if (row.isSelfAuthored) {
                return (
                  <Tooltip title="不允许审核自己提交的文档">
                    <span style={{ color: '#8c8c8c', cursor: 'not-allowed' }}>
                      不可自审
                    </span>
                  </Tooltip>
                )
              }
              return (
                <Space>
                  <button
                    type="button"
                    className="kh-link-btn"
                    onClick={() => {
                      setTask(row)
                      setAction('approve')
                      setComment('内容符合规范，准予发布')
                    }}
                  >
                    通过
                  </button>
                  <button
                    type="button"
                    className="kh-link-btn kh-link-btn--danger"
                    onClick={() => {
                      setTask(row)
                      setAction('reject')
                      setComment('')
                    }}
                  >
                    驳回
                  </button>
                </Space>
              )
            },
          },
        ]}
      />

      <Modal
        title={action === 'approve' ? '审核通过' : '审核驳回'}
        open={Boolean(task)}
        onCancel={() => setTask(null)}
        onOk={async () => {
          if (!task) return
          if (action === 'reject' && !comment.trim()) {
            message.error('驳回时必须填写审核意见')
            return
          }
          try {
            if (action === 'approve') {
              await documentApi.approve(task.id, comment.trim() || undefined)
              message.success('已审核通过')
            } else {
              await documentApi.reject(task.id, comment.trim())
              message.success('已驳回')
            }
            setTask(null)
            void load()
          } catch (error) {
            message.error(
              error instanceof ApiError ? error.message : '操作失败',
            )
          }
        }}
      >
        <p>文档：{task?.documentTitle || task?.documentId}</p>
        <Input.TextArea
          rows={4}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={
            action === 'approve'
              ? '请输入审核意见（可选）'
              : '请输入驳回原因（必填）'
          }
        />
      </Modal>
    </div>
  )
}
