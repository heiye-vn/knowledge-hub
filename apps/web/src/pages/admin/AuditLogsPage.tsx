import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { Dayjs } from 'dayjs'
import {
  DownloadOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import {
  Alert,
  Button,
  DatePicker,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  message,
} from 'antd'
import type { TableColumnsType } from 'antd'
import { auditApi, userApi } from '../../api'
import { ApiError } from '../../api/client'
import {
  AUDIT_ACTION_OPTIONS,
  getAuditActionMeta,
} from '../../constants/audit'
import { parseUserAgent } from '../../constants/audit-ua'
import type {
  AuditLogFilterQuery,
  AuditLogItem,
  UserVO,
} from '../../types'

const { RangePicker } = DatePicker

interface AuditFilterForm {
  action?: string
  actorId?: string
  targetId: string
  ip: string
  range: [Dayjs | null, Dayjs | null] | null
}

const INITIAL_FILTER: AuditFilterForm = {
  action: undefined,
  actorId: undefined,
  targetId: '',
  ip: '',
  range: null,
}

function formatAuditTime(value?: string | null): string {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function buildFilterPayload(form: AuditFilterForm): AuditLogFilterQuery {
  const payload: AuditLogFilterQuery = {}
  if (form.action) payload.action = form.action
  if (form.actorId) payload.actorId = form.actorId
  const targetId = form.targetId.trim()
  if (targetId) payload.targetId = targetId
  const ip = form.ip.trim()
  if (ip) payload.ip = ip
  if (form.range?.[0]) {
    payload.from = form.range[0].startOf('day').toISOString()
  }
  if (form.range?.[1]) {
    payload.to = form.range[1].endOf('day').toISOString()
  }
  return payload
}

function triggerBrowserDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function AuditLogsPage() {
  const [draft, setDraft] = useState<AuditFilterForm>(INITIAL_FILTER)
  const [applied, setApplied] = useState<AuditFilterForm>(INITIAL_FILTER)
  const [items, setItems] = useState<AuditLogItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [users, setUsers] = useState<UserVO[]>([])

  useEffect(() => {
    let cancelled = false
    userApi
      .page({ page: 1, pageSize: 100 })
      .then((res) => {
        if (!cancelled) setUsers(res.items)
      })
      .catch(() => {
        // 操作人下拉加载失败时不阻塞审计日志主查询
      })
    return () => {
      cancelled = true
    }
  }, [])

  const loadLogs = useCallback(
    async (
      filterForm: AuditFilterForm,
      nextPage: number,
      nextPageSize: number,
    ) => {
      setLoading(true)
      setErrorText(null)
      try {
        const res = await auditApi.page({
          ...buildFilterPayload(filterForm),
          page: nextPage,
          pageSize: nextPageSize,
        })
        setItems(res.items)
        setTotal(res.total)
        setPage(res.page)
        setPageSize(res.pageSize)
      } catch (error) {
        const text =
          error instanceof ApiError
            ? error.message
            : '加载审计日志失败，请检查网络连接后重试'
        setErrorText(text)
      } finally {
        setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    void loadLogs(applied, page, pageSize)
  }, [applied, page, pageSize, loadLogs])

  const userOptions = useMemo(
    () =>
      users.map((u) => {
        const label = u.realName?.trim()
          ? `${u.realName.trim()} (${u.username})`
          : u.username
        return { value: u.id, label }
      }),
    [users],
  )

  const validateFilter = (form: AuditFilterForm): boolean => {
    const targetId = form.targetId.trim()
    if (targetId && !/^\d+$/.test(targetId)) {
      message.warning('目标文档 ID 必须为纯数字')
      return false
    }
    return true
  }

  const handleSearch = () => {
    if (!validateFilter(draft)) return
    setPage(1)
    setApplied({ ...draft })
  }

  const handleReset = () => {
    setDraft(INITIAL_FILTER)
    setPage(1)
    setApplied(INITIAL_FILTER)
  }

  const handleExport = async () => {
    if (!validateFilter(draft)) return
    setExporting(true)
    try {
      const result = await auditApi.exportCsv(buildFilterPayload(draft))
      const fallbackName = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`
      triggerBrowserDownload(result.blob, result.filename || fallbackName)
      if (result.truncated) {
        message.warning(
          `已导出 ${result.count ?? 5000} 条审计日志（单次导出上限 5000 条，建议缩小筛选时间范围）`,
        )
      } else if (result.count === 0) {
        message.info('当前筛选条件下暂无记录，已导出表头模板')
      } else {
        message.success(
          `已导出 ${result.count ?? ''} 条审计日志 CSV`.replace(/\s+/g, ' '),
        )
      }
    } catch (error) {
      message.error(
        error instanceof ApiError
          ? error.message
          : '导出审计日志失败，请稍后重试',
      )
    } finally {
      setExporting(false)
    }
  }

  const columns = useMemo<TableColumnsType<AuditLogItem>>(
    () => [
      {
        title: '操作时间',
        dataIndex: 'createdAt',
        width: 150,
        render: (value: string) => (
          <span className="kh-audit-mono">{formatAuditTime(value)}</span>
        ),
      },
      {
        title: '操作人',
        dataIndex: 'actorName',
        width: 122,
        ellipsis: { showTitle: true },
      },
      {
        title: '操作类型',
        dataIndex: 'action',
        width: 164,
        render: (action: string) => {
          const meta = getAuditActionMeta(action)
          return (
            <Tag color={meta.color} icon={meta.icon} style={{ marginInlineEnd: 0 }}>
              {meta.label}
            </Tag>
          )
        },
      },
      {
        title: '操作内容',
        dataIndex: 'targetName',
        render: (name: string | null, row) => (
          <div className="kh-audit-content">
            <span>{name ?? '-'}</span>
            {row.detail ? (
              <span className="kh-dash-auth-muted"> · {row.detail}</span>
            ) : null}
          </div>
        ),
      },
      {
        title: '相关文档',
        width: '18%',
        ellipsis: true,
        render: (_, row) => {
          if (
            row.targetType !== 'document' ||
            !row.targetId ||
            !row.targetName
          ) {
            return '-'
          }
          if (!row.targetExists) {
            return (
              <span
                className="kh-dash-deleted"
                title={`${row.targetName}（已删除）`}
              >
                {row.targetName}（已删除）
              </span>
            )
          }
          return (
            <Link to={`/documents/${row.targetId}`} title={row.targetName}>
              {row.targetName}
            </Link>
          )
        },
      },
      {
        title: '客户端 IP',
        dataIndex: 'ip',
        width: 120,
        ellipsis: true,
        render: (ip: string | null) =>
          ip ? (
            <span className="kh-audit-mono" title={ip}>
              {ip}
            </span>
          ) : (
            '-'
          ),
      },
      {
        title: '终端环境',
        dataIndex: 'userAgent',
        width: 146,
        ellipsis: true,
        render: (ua: string | null) => {
          const parsed = parseUserAgent(ua)
          if (!parsed) return '-'
          return (
            <Tooltip title={ua} placement="topLeft">
              <span className="kh-audit-ua">{parsed.summary}</span>
            </Tooltip>
          )
        },
      },
    ],
    [],
  )

  return (
    <div className="kh-page">
      <div className="kh-audit-toolbar">
        <div className="kh-audit-filters">
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="操作类型"
            style={{ width: 156 }}
            value={draft.action}
            options={AUDIT_ACTION_OPTIONS}
            onChange={(value) => setDraft((prev) => ({ ...prev, action: value }))}
          />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="操作人"
            style={{ width: 176 }}
            value={draft.actorId}
            options={userOptions}
            onChange={(value) =>
              setDraft((prev) => ({ ...prev, actorId: value }))
            }
          />
          <Input
            allowClear
            placeholder="目标文档 ID"
            style={{ width: 156 }}
            value={draft.targetId}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, targetId: e.target.value }))
            }
            onPressEnter={handleSearch}
          />
          <Input
            allowClear
            placeholder="客户端 IP"
            style={{ width: 144 }}
            value={draft.ip}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, ip: e.target.value }))
            }
            onPressEnter={handleSearch}
          />
          <RangePicker
            style={{ width: 240 }}
            value={draft.range}
            placeholder={['开始日期', '结束日期']}
            onChange={(dates) =>
              setDraft((prev) => ({
                ...prev,
                range: dates
                  ? [dates[0] ?? null, dates[1] ?? null]
                  : null,
              }))
            }
          />
          <Space size={8}>
            <Button
              type="primary"
              icon={<SearchOutlined />}
              onClick={handleSearch}
            >
              查询
            </Button>
            <Button onClick={handleReset}>重置</Button>
          </Space>
        </div>

        <Space size={8} className="kh-audit-actions">
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void loadLogs(applied, page, pageSize)}
            loading={loading}
          >
            刷新
          </Button>
          <Button
            icon={<DownloadOutlined />}
            loading={exporting}
            onClick={() => void handleExport()}
          >
            导出 CSV
          </Button>
        </Space>
      </div>

      {errorText ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="审计日志加载失败"
          description={errorText}
          action={
            <Button
              size="small"
              onClick={() => void loadLogs(applied, page, pageSize)}
            >
              重试
            </Button>
          }
        />
      ) : null}

      <Table<AuditLogItem>
        className="kh-audit-table"
        rowKey="id"
        size="middle"
        tableLayout="fixed"
        columns={columns}
        dataSource={items}
        loading={loading}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: ['10', '20', '50', '100'],
          showTotal: (count) => `共 ${count} 条审计记录`,
          onChange: (nextPage, nextSize) => {
            if (nextSize !== pageSize) {
              setPage(1)
              setPageSize(nextSize)
            } else {
              setPage(nextPage)
            }
          },
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="暂无符合条件的审计日志"
            />
          ),
        }}
      />
    </div>
  )
}
