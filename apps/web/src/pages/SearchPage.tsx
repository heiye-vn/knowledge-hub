import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ClockCircleOutlined, SearchOutlined } from '@ant-design/icons'
import {
  Button,
  Input,
  Pagination,
  Select,
  Space,
  Tag,
  message,
} from 'antd'
import { categoryApi, searchApi } from '../api'
import { ApiError } from '../api/client'
import type { SearchHit } from '../types'
import {
  DOC_STATUS,
  flattenCategories,
  formatTime,
  getVisibilityMeta,
  normalizeSearchTags,
  parseHighlightSegments,
  pickSearchSnippet,
} from '../utils'
import { FileTypeIcon } from '../components/FileTypeIcon'
import { KhIcon } from '../components/icons'
import { KhEmpty } from '../components/KhEmpty'

function renderHighlighted(text?: string) {
  return parseHighlightSegments(text).map((seg, i) =>
    seg.highlighted ? <em key={i}>{seg.text}</em> : <span key={i}>{seg.text}</span>,
  )
}

export default function SearchPage() {
  const [searchParams] = useSearchParams()
  const initialQuery = searchParams.get('q') || ''
  const [keyword, setKeyword] = useState(initialQuery)
  const [categoryId, setCategoryId] = useState<string>()
  const [categories, setCategories] = useState<{ value: string; label: string }[]>([])
  const [page, setPage] = useState(1)
  const [pageSize] = useState(10)
  const [total, setTotal] = useState(0)
  const [items, setItems] = useState<SearchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [elapsed, setElapsed] = useState<number | null>(null)
  const lastAutoQueryRef = useRef<string>('')

  useEffect(() => {
    categoryApi
      .tree()
      .then((tree) =>
        setCategories(
          flattenCategories(tree).map((item) => ({
            value: item.id,
            label: item.label,
          })),
        ),
      )
      .catch(() => setCategories([]))
  }, [])

  async function runSearch(nextPage = 1, overrideKeyword?: string) {
    const q = (overrideKeyword ?? keyword).trim()
    if (!q) {
      message.warning('请输入关键词')
      return
    }
    setLoading(true)
    const started = performance.now()
    try {
      const res = await searchApi.search({
        query: q,
        page: nextPage,
        pageSize,
        categoryId: categoryId || undefined,
      })
      setItems(res.hits || [])
      setTotal(res.total || 0)
      setPage(nextPage)
      setElapsed((performance.now() - started) / 1000)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '搜索失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const q = initialQuery.trim()
    if (!q || lastAutoQueryRef.current === q) return
    lastAutoQueryRef.current = q
    setKeyword(q)
    void runSearch(1, q)
  }, [initialQuery])

  return (
    <div className="kh-page">
      <p className="kh-access-hint">
        只会检索你有权限的已发布文档：公开、所在团队，以及自己写的。
      </p>
      <search aria-label="知识库全文检索">
        <div className="kh-search-bar">
          <Input
            size="large"
            allowClear
            prefix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
            placeholder="输入关键词，检索你有权限的文档"
            aria-label="搜索关键词"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onPressEnter={(e) => {
              if (e.nativeEvent.isComposing) return
              void runSearch(1)
            }}
          />
          <Button
            type="primary"
            size="large"
            loading={loading}
            onClick={() => void runSearch(1)}
          >
            搜索
          </Button>
        </div>
        <div className="kh-filters">
          <Select
            allowClear
            style={{ width: 180 }}
            placeholder="分类"
            aria-label="按分类筛选"
            value={categoryId}
            onChange={setCategoryId}
            options={categories}
          />
          <Button
            onClick={() => {
              setCategoryId(undefined)
            }}
          >
            清空
          </Button>
        </div>
      </search>

      {elapsed !== null ? (
        <div className="kh-result-meta">
          <span>
            找到约 {total} 条结果（用时 {elapsed.toFixed(2)} 秒）
          </span>
          <span>相关度排序</span>
        </div>
      ) : null}

      {!items.length && elapsed !== null ? (
        <KhEmpty icon="empty" description="没有匹配的文档" />
      ) : null}

      {items.map((hit) => {
        const titleHtml = hit.highlight?.title?.[0] || hit.title
        const snippet = pickSearchSnippet(hit)
        const statusMeta =
          hit.status != null ? DOC_STATUS[hit.status] : undefined
        const vis = getVisibilityMeta(hit)
        const tags = normalizeSearchTags(hit.tags)
        return (
          <div className="kh-hit" key={hit.id}>
            <div className="kh-hit-icon">
              <FileTypeIcon name={hit.title} size={28} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Link className="kh-hit-title" to={`/documents/${hit.id}`}>
                {renderHighlighted(titleHtml)}
              </Link>
              {snippet ? (
                <div className="kh-hit-snippet">
                  {renderHighlighted(snippet)}
                </div>
              ) : null}
              <div className="kh-hit-meta">
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <KhIcon name="documents" size={12} /> 来自文档库
                </span>
                <span>
                  <ClockCircleOutlined /> 更新时间: {formatTime(hit.publishTime)}
                </span>
                {statusMeta ? (
                  <Tag color={statusMeta.color} variant={statusMeta.variant}>
                    {statusMeta.label}
                  </Tag>
                ) : null}
                <Tag color={vis.color}>{vis.label}</Tag>
                {tags.length ? (
                  <Space size={4} wrap>
                    {tags.map((t) => (
                      <Tag key={t}>{t}</Tag>
                    ))}
                  </Space>
                ) : null}
              </div>
            </div>
          </div>
        )
      })}

      {total > pageSize ? (
        <div style={{ marginTop: 16, textAlign: 'right' }}>
          <Pagination
            current={page}
            pageSize={pageSize}
            total={total}
            onChange={(p) => void runSearch(p)}
          />
        </div>
      ) : null}
    </div>
  )
}
