import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { echarts, type EChartsOption } from '../lib/echarts'
import {
  ApartmentOutlined,
  ArrowLeftOutlined,
  BranchesOutlined,
  ClearOutlined,
  DownloadOutlined,
  FileTextOutlined,
  FullscreenExitOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MessageOutlined,
  NodeIndexOutlined,
  ReloadOutlined,
  SearchOutlined,
  SyncOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons'
import {
  Alert,
  Badge,
  Breadcrumb,
  Button,
  Empty,
  Input,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  message,
} from 'antd'
import { categoryApi, graphApi, taskApi } from '../api'
import { ApiError } from '../api/client'
import { useAuth } from '../auth'
import {
  ForceGraph,
  type ForceGraphRef,
  type GraphLayoutMode,
} from '../components/ForceGraph'
import { KhEmpty } from '../components/KhEmpty'
import { KhIcon } from '../components/icons'
import {
  KG_DOC_NODE_COLOR,
  KG_ENTITY_TYPE_ORDER,
  KG_VIEW_SCOPE_OPTIONS,
  formatChunkSnippet,
  getEntityTypeColor,
  getEntityTypeLabel,
  getEntityTypeMeta,
  getRelationLabel,
} from '../constants/kg'
import type {
  GraphCoverage,
  GraphDocumentSummary,
  GraphEntityDetail,
  GraphNeighborItem,
  GraphOverview,
  GraphViewEdge,
  GraphViewNode,
  GraphViewScope,
} from '../types'
import { flattenCategories, formatTime } from '../utils'

/** 10 类实体占比环形图（使用统一中文映射与配色） */
function EntityTypePie({
  data,
  onSelectType,
}: {
  data: Array<{ type: string; count: number }>
  onSelectType?: (type: string) => void
}) {
  const chartRef = useRef<HTMLDivElement>(null)
  const onSelectRef = useRef(onSelectType)
  onSelectRef.current = onSelectType

  useEffect(() => {
    if (!chartRef.current || !data.length) return
    const chart = echarts.init(chartRef.current)
    const pieData = data.map((d) => ({
      name: getEntityTypeLabel(d.type),
      rawType: d.type,
      value: d.count,
      itemStyle: { color: getEntityTypeColor(d.type) },
    }))
    const option: EChartsOption = {
      tooltip: {
        trigger: 'item',
        confine: true,
        formatter: '{b}: {c} ({d}%)',
      },
      legend: {
        bottom: 0,
        left: 'center',
        itemWidth: 9,
        itemHeight: 9,
        itemGap: 8,
        textStyle: { fontSize: 11, color: '#5a6577' },
        type: 'scroll',
      },
      series: [
        {
          name: '实体类型',
          type: 'pie',
          radius: ['42%', '68%'],
          center: ['50%', '41%'],
          avoidLabelOverlap: true,
          itemStyle: {
            borderRadius: 4,
            borderColor: '#ffffff',
            borderWidth: 2,
          },
          label: { show: false },
          emphasis: {
            label: {
              show: true,
              fontSize: 12,
              fontWeight: 600,
              color: '#1b2a41',
            },
          },
          data: pieData,
        },
      ],
    }
    chart.setOption(option)
    chart.on('click', (params) => {
      const rawType = (params.data as { rawType?: string } | undefined)?.rawType
      if (rawType && onSelectRef.current) {
        onSelectRef.current(rawType)
      }
    })

    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(chartRef.current)

    return () => {
      observer.disconnect()
      chart.dispose()
    }
  }, [data])

  if (!data.length) {
    return (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无实体类型分布" />
    )
  }

  return (
    <div
      ref={chartRef}
      className="kh-type-pie"
      style={{ width: '100%', height: 176 }}
    />
  )
}

function mergeGraphNodes(
  base: GraphViewNode[],
  incoming: GraphViewNode[],
): { nodes: GraphViewNode[]; added: number } {
  const map = new Map<string, GraphViewNode>()
  for (const n of base) map.set(n.id, n)
  let added = 0
  for (const n of incoming) {
    if (!map.has(n.id)) {
      map.set(n.id, n)
      added += 1
    } else {
      const prev = map.get(n.id)!
      map.set(n.id, {
        ...prev,
        description: prev.description || n.description,
        aliases: prev.aliases?.length ? prev.aliases : n.aliases,
      })
    }
  }
  return { nodes: [...map.values()], added }
}

function mergeGraphEdges(
  base: GraphViewEdge[],
  incoming: GraphViewEdge[],
): { edges: GraphViewEdge[]; added: number } {
  const map = new Map<string, GraphViewEdge>()
  const edgeKey = (e: GraphViewEdge) =>
    `${e.kind}|${e.source}|${e.target}|${e.relation}`
  for (const e of base) map.set(edgeKey(e), e)
  let added = 0
  for (const e of incoming) {
    const k = edgeKey(e)
    if (!map.has(k)) {
      map.set(k, e)
      added += 1
    }
  }
  return { edges: [...map.values()], added }
}

interface RebuildProgressState {
  taskId: string
  phase: 'queued' | 'running' | 'completed' | 'failed'
  total?: number
  completed?: number
  failed?: number
  text: string
}

export default function GraphPage() {
  const navigate = useNavigate()
  const user = useAuth()
  const isAdmin = Boolean(user?.roles?.includes('ROLE_ADMIN'))
  const graphRef = useRef<ForceGraphRef>(null)

  // 顶栏范围切片与筛选条件
  const [scope, setScope] = useState<GraphViewScope>('all')
  const [categoryId, setCategoryId] = useState<string | undefined>()
  const [categories, setCategories] = useState<
    Array<{ value: string; label: string }>
  >([])
  const [focusedDocId, setFocusedDocId] = useState<string | undefined>()
  const [keyword, setKeyword] = useState('')
  const [entityType, setEntityType] = useState<string | undefined>()
  const [includeDocuments, setIncludeDocuments] = useState(false)
  const [entityLimit, setEntityLimit] = useState(40)
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>('force')

  // 左侧导航栏状态
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [docSearch, setDocSearch] = useState('')

  // 画布主数据与局部扩展/聚焦子图态
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<GraphOverview | null>(null)
  const [coverage, setCoverage] = useState<GraphCoverage | null>(null)
  const [canvasNodes, setCanvasNodes] = useState<GraphViewNode[]>([])
  const [canvasEdges, setCanvasEdges] = useState<GraphViewEdge[]>([])
  const [subgraphCenter, setSubgraphCenter] = useState<string | null>(null)
  const [expanding, setExpanding] = useState(false)

  // 右侧双态检查器状态
  const [selectedNode, setSelectedNode] = useState<GraphViewNode | null>(null)
  const [entityDetail, setEntityDetail] = useState<GraphEntityDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [expandedChunks, setExpandedChunks] = useState<Record<string, boolean>>({})

  // 管理员治理状态
  const [syncingOrphans, setSyncingOrphans] = useState(false)
  const [rebuildState, setRebuildState] = useState<RebuildProgressState | null>(
    null,
  )
  const pollTimerRef = useRef<number | null>(null)

  // 加载分类树（供左栏分类筛选）
  useEffect(() => {
    categoryApi
      .tree()
      .then((tree) => {
        setCategories(
          flattenCategories(tree).map((item) => ({
            value: item.id,
            label: item.label,
          })),
        )
      })
      .catch(() => setCategories([]))
  }, [])

  // 清理轮询定时器
  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current)
      }
    }
  }, [])

  const loadCoverage = useCallback(
    async (targetScope: GraphViewScope, targetCategoryId?: string) => {
      try {
        const cov = await graphApi.coverage({
          scope: targetScope,
          categoryId: targetCategoryId || undefined,
        })
        setCoverage(cov)
      } catch {
        setCoverage(null)
      }
    },
    [],
  )

  const loadOverview = useCallback(
    async (overrides?: {
      scope?: GraphViewScope
      categoryId?: string | undefined
      documentId?: string | undefined
      keyword?: string
      entityType?: string | undefined
      includeDocuments?: boolean
      entityLimit?: number
    }) => {
      const nextScope = overrides?.scope ?? scope
      const nextCategoryId =
        overrides && 'categoryId' in overrides ? overrides.categoryId : categoryId
      const nextDocumentId =
        overrides && 'documentId' in overrides ? overrides.documentId : focusedDocId
      const nextKeyword =
        overrides && 'keyword' in overrides ? overrides.keyword ?? '' : keyword
      const nextEntityType =
        overrides && 'entityType' in overrides ? overrides.entityType : entityType
      const nextIncludeDocs =
        overrides && 'includeDocuments' in overrides
          ? Boolean(overrides.includeDocuments)
          : includeDocuments
      const nextEntityLimit = overrides?.entityLimit ?? entityLimit

      setLoading(true)
      try {
        const [overviewRes] = await Promise.all([
          graphApi.overview({
            scope: nextScope,
            categoryId: nextCategoryId || undefined,
            documentId: nextDocumentId || undefined,
            keyword: nextKeyword.trim() || undefined,
            entityType: nextEntityType || undefined,
            includeDocuments: nextIncludeDocs,
            entityLimit: nextEntityLimit,
            docLimit: 60,
          }),
          loadCoverage(nextScope, nextCategoryId),
        ])
        setData(overviewRes)
        setCanvasNodes(overviewRes.nodes)
        setCanvasEdges(overviewRes.edges)
        setSubgraphCenter(null)
      } catch (error) {
        message.error(
          error instanceof ApiError ? error.message : '知识图谱数据加载失败',
        )
      } finally {
        setLoading(false)
      }
    },
    [
      scope,
      categoryId,
      focusedDocId,
      keyword,
      entityType,
      includeDocuments,
      entityLimit,
      loadCoverage,
    ],
  )

  // 首次进入加载核心骨架
  useEffect(() => {
    void loadOverview()
  }, [])

  // 加载实体详情与原文溯源
  const loadEntityDetail = useCallback(
    async (entityName: string) => {
      setDetailLoading(true)
      setExpandedChunks({})
      try {
        const detail = await graphApi.entityDetail({
          name: entityName,
          scope,
          categoryId: categoryId || undefined,
          documentId: focusedDocId || undefined,
          chunkLimit: 10,
          relationLimit: 40,
        })
        setEntityDetail(detail)
      } catch (error) {
        message.error(
          error instanceof ApiError ? error.message : '实体溯源详情加载失败',
        )
        setEntityDetail(null)
      } finally {
        setDetailLoading(false)
      }
    },
    [scope, categoryId, focusedDocId],
  )

  const handleNodeClick = useCallback(
    (node: GraphViewNode) => {
      setSelectedNode(node)
      if (node.kind === 'entity') {
        void loadEntityDetail(node.name)
      } else {
        setEntityDetail(null)
      }
    },
    [loadEntityDetail],
  )

  // 切换顶栏范围切片
  const handleScopeChange = (nextScope: GraphViewScope) => {
    setScope(nextScope)
    setFocusedDocId(undefined)
    setSelectedNode(null)
    setEntityDetail(null)
    setSubgraphCenter(null)
    void loadOverview({ scope: nextScope, documentId: undefined })
  }

  // 切换分类筛选
  const handleCategoryChange = (nextCategoryId?: string) => {
    setCategoryId(nextCategoryId)
    setFocusedDocId(undefined)
    setSelectedNode(null)
    setEntityDetail(null)
    void loadOverview({ categoryId: nextCategoryId, documentId: undefined })
  }

  // 点击左侧文档进入单篇聚焦子图
  const handleFocusDocument = (doc: GraphDocumentSummary) => {
    setFocusedDocId(doc.id)
    setSubgraphCenter(null)
    const docNode: GraphViewNode = {
      id: `doc:${doc.id}`,
      name: doc.title,
      kind: 'document',
      type: 'DOCUMENT',
      documentId: doc.id,
      updatedAt: doc.updatedAt,
      description: doc.summary,
    }
    setSelectedNode(docNode)
    setEntityDetail(null)
    void loadOverview({ documentId: doc.id })
  }

  // 返回全景核心骨架
  const handleReturnToOverview = () => {
    setFocusedDocId(undefined)
    setSubgraphCenter(null)
    setSelectedNode(null)
    setEntityDetail(null)
    void loadOverview({ documentId: undefined })
  }

  // 点击 TOP 5 热门实体直接聚焦画布并打开右栏溯源检查器
  const handleSelectTopEntity = (entityName: string, type: string | null) => {
    const existing = canvasNodes.find((n) => n.id === `entity:${entityName}`)
    const targetNode: GraphViewNode = existing ?? {
      id: `entity:${entityName}`,
      name: entityName,
      kind: 'entity',
      type: type ?? 'CONCEPT',
    }
    setSelectedNode(targetNode)
    void loadEntityDetail(entityName)
    if (existing) {
      graphRef.current?.focusNode(existing.id)
    }
  }

  // 展开 1~2 跳邻居（增量合并到当前画布）
  const handleExpandNeighbors = async (entityName: string, hops: 1 | 2) => {
    setExpanding(true)
    try {
      const sub = await graphApi.subgraph({
        name: entityName,
        hops,
        limit: hops === 2 ? 40 : 25,
        scope,
        categoryId: categoryId || undefined,
        documentId: focusedDocId || undefined,
      })
      if (!sub.neo4jAvailable) {
        message.warning('图谱引擎（Neo4j）当前不可用，无法展开邻居')
        return
      }
      const mergedNodes = mergeGraphNodes(canvasNodes, sub.nodes)
      const mergedEdges = mergeGraphEdges(canvasEdges, sub.edges)
      setCanvasNodes(mergedNodes.nodes)
      setCanvasEdges(mergedEdges.edges)
      if (mergedNodes.added === 0 && mergedEdges.added === 0) {
        message.info(`「${entityName}」的 ${hops} 跳可见邻居已全部在画布中`)
      } else {
        message.success(
          `已展开 ${hops} 跳邻居：新增 ${mergedNodes.added} 个节点、${mergedEdges.added} 条关系`,
        )
      }
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : '展开邻居子图失败',
      )
    } finally {
      setExpanding(false)
    }
  }

  // 仅聚焦子图（以当前实体为中心切换画布）
  const handleFocusSubgraph = async (entityName: string) => {
    setExpanding(true)
    try {
      const sub = await graphApi.subgraph({
        name: entityName,
        hops: 2,
        limit: 36,
        scope,
        categoryId: categoryId || undefined,
        documentId: focusedDocId || undefined,
      })
      if (!sub.neo4jAvailable) {
        message.warning('图谱引擎（Neo4j）当前不可用')
        return
      }
      if (!sub.nodes.length) {
        message.info(`当前范围内未找到「${entityName}」的关联子图`)
        return
      }
      setCanvasNodes(sub.nodes)
      setCanvasEdges(sub.edges)
      setSubgraphCenter(entityName)
      const centerNode =
        sub.nodes.find((n) => n.id === `entity:${entityName}`) ?? sub.nodes[0]
      setSelectedNode(centerNode)
      message.success(
        `已聚焦「${entityName}」子图（${sub.nodes.length} 节点 / ${sub.edges.length} 关系）`,
      )
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '聚焦子图失败')
    } finally {
      setExpanding(false)
    }
  }

  // 点击检查器内的邻居实体：画布已有则高亮，画布没有则自动增量补充并选中
  const handleSelectNeighbor = async (neighbor: GraphNeighborItem) => {
    const id = `entity:${neighbor.entity.name}`
    const existing = canvasNodes.find((n) => n.id === id)
    if (existing) {
      setSelectedNode(existing)
      void loadEntityDetail(existing.name)
      graphRef.current?.focusNode(existing.id)
      return
    }
    const nextNode: GraphViewNode = {
      id,
      name: neighbor.entity.name,
      kind: 'entity',
      type: neighbor.entity.type,
      description: neighbor.entity.description,
    }
    setCanvasNodes((prev) => mergeGraphNodes(prev, [nextNode]).nodes)
    if (selectedNode?.kind === 'entity') {
      const edge: GraphViewEdge =
        neighbor.direction === 'out'
          ? {
              source: selectedNode.id,
              target: id,
              relation: neighbor.relation,
              kind: 'related',
              weight: neighbor.weight,
            }
          : {
              source: id,
              target: selectedNode.id,
              relation: neighbor.relation,
              kind: 'related',
              weight: neighbor.weight,
            }
      setCanvasEdges((prev) => mergeGraphEdges(prev, [edge]).edges)
    }
    setSelectedNode(nextNode)
    void loadEntityDetail(neighbor.entity.name)
  }

  // 管理员：清理孤儿节点
  const handleSyncOrphans = async () => {
    setSyncingOrphans(true)
    try {
      const res = await graphApi.syncOrphans()
      if (
        res.removedDocuments === 0 &&
        res.removedOrphanChunks === 0 &&
        res.removedOrphanEntities === 0
      ) {
        message.info(`扫描 ${res.scannedNeo4jDocs} 篇图谱文档，未发现孤儿节点`)
      } else {
        message.success(
          `清理完成：移除 ${res.removedDocuments} 篇孤儿文档、${res.removedOrphanChunks} 个悬空块、${res.removedOrphanEntities} 个孤儿实体`,
        )
      }
      void loadOverview()
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : '孤儿节点清理失败',
      )
    } finally {
      setSyncingOrphans(false)
    }
  }

  // 管理员：轮询全量重建任务状态（兼容父任务 fan-out 为单篇子任务）
  const pollRebuildTasks = useCallback(
    async (parentTaskId: string, childTaskIds?: string[]) => {
      try {
        if (!childTaskIds || childTaskIds.length === 0) {
          const st = await taskApi.status(parentTaskId)
          if (st.state === 'completed') {
            const fanned = (st.result as { taskIds?: string[] } | null)?.taskIds
            if (Array.isArray(fanned) && fanned.length > 0) {
              setRebuildState({
                taskId: parentTaskId,
                phase: 'running',
                total: fanned.length,
                completed: 0,
                failed: 0,
                text: `重建进行中（0/${fanned.length} 篇）`,
              })
              pollTimerRef.current = window.setTimeout(
                () => void pollRebuildTasks(parentTaskId, fanned),
                3000,
              )
              return
            }
            setRebuildState({
              taskId: parentTaskId,
              phase: 'completed',
              text: '图谱全量重建已完成',
            })
            message.success('图谱全量重建已完成，已自动刷新视图')
            void loadOverview()
            return
          }
          if (st.state === 'failed') {
            setRebuildState({
              taskId: parentTaskId,
              phase: 'failed',
              text: `重建失败：${st.failedReason || '请查看服务端日志'}`,
            })
            return
          }
          setRebuildState({
            taskId: parentTaskId,
            phase: st.state === 'active' ? 'running' : 'queued',
            text: st.state === 'active' ? '正在调度全量重建任务...' : '重建任务排队中...',
          })
          pollTimerRef.current = window.setTimeout(
            () => void pollRebuildTasks(parentTaskId),
            2500,
          )
          return
        }

        const statuses = await Promise.all(
          childTaskIds.map((id) =>
            taskApi.status(id).catch(() => ({ state: 'completed' })),
          ),
        )
        const completed = statuses.filter((s) => s.state === 'completed').length
        const failed = statuses.filter((s) => s.state === 'failed').length
        const finished = completed + failed
        const total = childTaskIds.length

        if (finished >= total) {
          if (failed > 0) {
            setRebuildState({
              taskId: parentTaskId,
              phase: 'failed',
              total,
              completed,
              failed,
              text: `重建结束：成功 ${completed} 篇，失败 ${failed} 篇`,
            })
          } else {
            setRebuildState({
              taskId: parentTaskId,
              phase: 'completed',
              total,
              completed,
              failed: 0,
              text: `重建完成（${completed}/${total} 篇）`,
            })
            message.success(`全量图谱重建已完成（${completed}/${total} 篇）`)
          }
          void loadOverview()
          return
        }

        setRebuildState({
          taskId: parentTaskId,
          phase: 'running',
          total,
          completed,
          failed,
          text: `重建进行中（${finished}/${total} 篇）`,
        })
        pollTimerRef.current = window.setTimeout(
          () => void pollRebuildTasks(parentTaskId, childTaskIds),
          3500,
        )
      } catch {
        setRebuildState({
          taskId: parentTaskId,
          phase: 'failed',
          text: '任务进度查询中断，请稍后手动刷新',
        })
      }
    },
    [loadOverview],
  )

  const handleRebuildAll = async () => {
    try {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current)
      }
      const res = await graphApi.build()
      setRebuildState({
        taskId: res.taskId,
        phase: 'queued',
        text: '全量重建任务已入队...',
      })
      message.success('全量图谱重建任务已提交，将在后台异步执行')
      pollTimerRef.current = window.setTimeout(
        () => void pollRebuildTasks(res.taskId),
        2000,
      )
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : '提交全量重建任务失败',
      )
    }
  }

  // 派生视图数据
  const neo4jOffline = Boolean(
    (data && !data.neo4jAvailable) || (coverage && !coverage.neo4jAvailable),
  )
  const documents = data?.documents ?? []
  const filteredDocs = useMemo(() => {
    const q = docSearch.trim().toLowerCase()
    if (!q) return documents
    return documents.filter(
      (doc) =>
        doc.title.toLowerCase().includes(q) ||
        doc.tags.some((t) => t.toLowerCase().includes(q)),
    )
  }, [documents, docSearch])

  const activeLegendTypes = useMemo(() => {
    const present = new Set<string>()
    for (const node of canvasNodes) {
      if (node.kind === 'entity') {
        present.add((node.type || 'CONCEPT').toUpperCase())
      }
    }
    return KG_ENTITY_TYPE_ORDER.filter((t) => present.has(t))
  }, [canvasNodes])

  const groupedRelations = useMemo(() => {
    const groups = new Map<string, GraphNeighborItem[]>()
    for (const rel of entityDetail?.relations ?? []) {
      const label = getRelationLabel(rel.relation)
      const list = groups.get(label) ?? []
      list.push(rel)
      groups.set(label, list)
    }
    return [...groups.entries()]
  }, [entityDetail])

  const selectedDocSummary = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== 'document') return null
    const id = selectedNode.documentId || selectedNode.id.replace(/^doc:/, '')
    if (data?.focusedDocument?.id === id) return data.focusedDocument
    return documents.find((doc) => doc.id === id) ?? null
  }, [selectedNode, data, documents])

  const scopeHint =
    KG_VIEW_SCOPE_OPTIONS.find((item) => item.value === scope)?.hint ?? ''

  const coveragePercent = coverage
    ? Math.round(coverage.coverageRate * 100)
    : null

  return (
    <div className="kh-graph-page">
      {/* 顶栏：范围切片 + 入图覆盖率 + 管理员治理入口 */}
      <div className="kh-graph-header">
        <div className="kh-graph-header-left">
          <Segmented
            value={scope}
            onChange={(val) => handleScopeChange(val as GraphViewScope)}
            options={KG_VIEW_SCOPE_OPTIONS.map((item) => ({
              value: item.value,
              label: item.label,
            }))}
          />
          <Tooltip
            title={
              neo4jOffline
                ? '图谱引擎（Neo4j）当前不可用'
                : `${scopeHint}；严格遵循 retrieve 零越权边界`
            }
          >
            <div
              className={`kh-graph-coverage-pill ${
                neo4jOffline
                  ? 'is-offline'
                  : coverage && coverage.missingCount > 0
                    ? 'is-partial'
                    : ''
              }`}
            >
              <NodeIndexOutlined />
              {neo4jOffline ? (
                <span>图谱引擎离线</span>
              ) : coverage ? (
                <span>
                  已入图 <b>{coverage.indexedCount}</b> / 已发布{' '}
                  <b>{coverage.publishedCount}</b> 篇（{coveragePercent}%）
                </span>
              ) : (
                <span>正在校验范围覆盖率...</span>
              )}
            </div>
          </Tooltip>
        </div>

        <div className="kh-graph-header-right">
          {rebuildState ? (
            <Tag
              color={
                rebuildState.phase === 'completed'
                  ? 'success'
                  : rebuildState.phase === 'failed'
                    ? 'error'
                    : 'processing'
              }
              icon={
                rebuildState.phase === 'running' ||
                rebuildState.phase === 'queued' ? (
                  <SyncOutlined spin />
                ) : undefined
              }
              closable={
                rebuildState.phase === 'completed' ||
                rebuildState.phase === 'failed'
              }
              onClose={() => setRebuildState(null)}
              style={{ margin: 0 }}
            >
              {rebuildState.text}
            </Tag>
          ) : null}

          {isAdmin ? (
            <Space size={8}>
              <Popconfirm
                title="清理 Neo4j 孤儿节点"
                description="将比对 PostgreSQL 已发布文档，删除 Neo4j 中已下线或已删除文档残留节点及悬空实体，确认继续？"
                okText="确认清理"
                cancelText="取消"
                onConfirm={() => void handleSyncOrphans()}
              >
                <Badge
                  count={coverage?.orphanCount ?? 0}
                  size="small"
                  offset={[-4, 2]}
                >
                  <Button
                    size="small"
                    icon={<ClearOutlined />}
                    loading={syncingOrphans}
                    disabled={neo4jOffline}
                  >
                    清理孤儿节点
                  </Button>
                </Badge>
              </Popconfirm>

              <Popconfirm
                title="全量重建知识图谱"
                description="将按当前抽取规则异步重建所有已发布文档的知识图谱（按单篇任务并发执行），确认触发？"
                okText="开始重建"
                cancelText="取消"
                onConfirm={() => void handleRebuildAll()}
              >
                <Button
                  size="small"
                  type="default"
                  icon={<SyncOutlined />}
                  disabled={
                    neo4jOffline ||
                    rebuildState?.phase === 'queued' ||
                    rebuildState?.phase === 'running'
                  }
                >
                  全量重建图谱
                </Button>
              </Popconfirm>
            </Space>
          ) : null}
        </div>
      </div>

      {/* Neo4j 不可用降级横幅（明确区分引擎故障与正常无数据） */}
      {neo4jOffline ? (
        <Alert
          type="warning"
          showIcon
          className="kh-graph-degrade-banner"
          title="知识图谱引擎（Neo4j）当前不可用，已进入降级状态"
          description="图谱拓扑查询与实体溯源暂时不可用，不影响全文检索与文档阅览。请确认 Neo4j 容器已启动且连接配置正常后重试。"
          action={
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={() => void loadOverview()}
            >
              重新检测
            </Button>
          }
        />
      ) : null}

      {/* 纯桌面三栏双态工作台 */}
      <div className="kh-graph-layout">
        {/* 左栏：可折叠文档导航栏 */}
        <aside
          className={`kh-graph-rail ${railCollapsed ? 'is-collapsed' : ''}`}
        >
          {railCollapsed ? (
            <div className="kh-graph-rail-collapsed">
              <Tooltip title="展开文档导航" placement="right">
                <Button
                  type="text"
                  size="small"
                  icon={<MenuUnfoldOutlined />}
                  onClick={() => setRailCollapsed(false)}
                />
              </Tooltip>
              <span className="kh-graph-rail-vertical-label">文档导航</span>
            </div>
          ) : (
            <>
              <div className="kh-graph-rail-head">
                <div className="kh-graph-rail-title">
                  <FileTextOutlined />
                  <span>文档导航</span>
                  <span className="kh-graph-rail-count">{documents.length}</span>
                </div>
                <Tooltip title="收起文档导航">
                  <Button
                    type="text"
                    size="small"
                    icon={<MenuFoldOutlined />}
                    onClick={() => setRailCollapsed(true)}
                  />
                </Tooltip>
              </div>

              <div className="kh-graph-rail-filters">
                <Select
                  allowClear
                  size="small"
                  placeholder="按分类筛选"
                  style={{ width: '100%' }}
                  value={categoryId}
                  onChange={handleCategoryChange}
                  options={categories}
                />
                <Input
                  allowClear
                  size="small"
                  placeholder="筛选列表内文档..."
                  prefix={<SearchOutlined style={{ color: '#9ca3af' }} />}
                  value={docSearch}
                  onChange={(e) => setDocSearch(e.target.value)}
                />
              </div>

              <button
                type="button"
                className={`kh-graph-rail-overview-btn ${
                  !focusedDocId && !subgraphCenter ? 'is-active' : ''
                }`}
                onClick={handleReturnToOverview}
              >
                <ApartmentOutlined />
                <span>全景核心骨架</span>
              </button>

              <div className="kh-graph-rail-list">
                {!filteredDocs.length ? (
                  <div className="kh-graph-rail-empty">
                    {documents.length
                      ? '无匹配标题的文档'
                      : '当前范围暂无已入图文档'}
                  </div>
                ) : (
                  filteredDocs.map((doc) => {
                    const active = focusedDocId === doc.id
                    return (
                      <button
                        type="button"
                        key={doc.id}
                        className={`kh-graph-doc-item ${active ? 'is-active' : ''}`}
                        onClick={() => handleFocusDocument(doc)}
                      >
                        <div className="kh-graph-doc-title" title={doc.title}>
                          {doc.title}
                        </div>
                        <div className="kh-graph-doc-meta">
                          <Tag
                            color={
                              doc.isPublic
                                ? 'blue'
                                : doc.teamId
                                  ? 'cyan'
                                  : 'default'
                            }
                            style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}
                          >
                            {doc.isPublic ? '公开' : doc.teamId ? '团队' : '个人'}
                          </Tag>
                          <span>
                            {doc.entityCount} 实体 · {doc.chunkCount} 块
                          </span>
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </>
          )}
        </aside>

        {/* 中栏：主图谱画布区 */}
        <section className="kh-graph-main">
          {/* 单篇下钻 / 子图聚焦面包屑条 */}
          {focusedDocId || subgraphCenter ? (
            <div className="kh-graph-breadcrumb-bar">
              <Breadcrumb
                items={[
                  {
                    title: (
                      <button
                        type="button"
                        className="kh-link-btn"
                        onClick={handleReturnToOverview}
                      >
                        全景核心图谱
                      </button>
                    ),
                  },
                  ...(focusedDocId
                    ? [
                        {
                          title: (
                            <span className="kh-graph-crumb-current">
                              {data?.focusedDocument?.title ||
                                `文档 ${focusedDocId}`}
                            </span>
                          ),
                        },
                      ]
                    : []),
                  ...(subgraphCenter
                    ? [
                        {
                          title: (
                            <span className="kh-graph-crumb-current">
                              子图聚焦：{subgraphCenter}
                            </span>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
              <Button
                size="small"
                type="link"
                icon={<ArrowLeftOutlined />}
                onClick={handleReturnToOverview}
              >
                返回全景骨架
              </Button>
            </div>
          ) : null}

          {/* 画布过滤与图层控制栏 */}
          <div className="kh-graph-toolbar">
            <Input
              allowClear
              size="small"
              placeholder="搜索实体、别名或文档标题"
              style={{ width: 200 }}
              value={keyword}
              prefix={<SearchOutlined style={{ color: '#9ca3af' }} />}
              onChange={(e) => setKeyword(e.target.value)}
              onPressEnter={(e) => {
                if (e.nativeEvent.isComposing) return
                void loadOverview()
              }}
            />
            <Select
              allowClear
              size="small"
              placeholder="实体类型"
              style={{ width: 132 }}
              value={entityType}
              onChange={(val) => {
                setEntityType(val)
                void loadOverview({ entityType: val })
              }}
              options={KG_ENTITY_TYPE_ORDER.map((type) => ({
                value: type,
                label: (
                  <span className="kh-graph-type-opt">
                    <i
                      style={{ background: getEntityTypeColor(type) }}
                    />
                    {getEntityTypeLabel(type)}
                  </span>
                ),
              }))}
            />
            <Select
              size="small"
              style={{ width: 92 }}
              value={entityLimit}
              disabled={Boolean(subgraphCenter)}
              onChange={(val) => {
                setEntityLimit(val)
                void loadOverview({ entityLimit: val })
              }}
              options={[
                { value: 30, label: '30 节点' },
                { value: 40, label: '40 节点' },
                { value: 60, label: '60 节点' },
                { value: 80, label: '80 节点' },
              ]}
            />
            <Tooltip title="在画布上叠加文档节点与提及连线（默认关闭以保持实体骨架清晰）">
              <label className="kh-graph-switch-label">
                <Switch
                  size="small"
                  checked={includeDocuments}
                  disabled={Boolean(subgraphCenter)}
                  onChange={(checked) => {
                    setIncludeDocuments(checked)
                    void loadOverview({ includeDocuments: checked })
                  }}
                />
                <span>文档图层</span>
              </label>
            </Tooltip>
            <Segmented
              size="small"
              value={layoutMode}
              onChange={(val) => setLayoutMode(val as GraphLayoutMode)}
              options={[
                { value: 'force', label: '力导向' },
                { value: 'circular', label: '环形' },
              ]}
            />
            <Space size={6} style={{ marginLeft: 'auto' }}>
              <Button
                size="small"
                type="primary"
                loading={loading}
                onClick={() => void loadOverview()}
              >
                查询
              </Button>
              <Button
                size="small"
                onClick={() => {
                  setKeyword('')
                  setEntityType(undefined)
                  setIncludeDocuments(false)
                  setEntityLimit(40)
                  setFocusedDocId(undefined)
                  setSubgraphCenter(null)
                  setSelectedNode(null)
                  setEntityDetail(null)
                  void loadOverview({
                    keyword: '',
                    entityType: undefined,
                    includeDocuments: false,
                    entityLimit: 40,
                    documentId: undefined,
                  })
                }}
              >
                重置
              </Button>
            </Space>
          </div>

          {/* 图谱核心画布 */}
          <div className="kh-graph-canvas">
            {!loading && !canvasNodes.length ? (
              <div className="kh-graph-empty">
                <KhEmpty
                  icon="graph"
                  description={
                    neo4jOffline
                      ? '图谱引擎（Neo4j）当前不可用，无法加载图谱节点。'
                      : '当前范围或筛选条件下暂无可展示的知识实体，可切换视图范围、放宽筛选或发布新文档。'
                  }
                />
              </div>
            ) : (
              <ForceGraph
                ref={graphRef}
                nodes={canvasNodes}
                edges={canvasEdges}
                loading={loading || expanding}
                layout={layoutMode}
                selectedNodeId={selectedNode?.id ?? null}
                onNodeClick={handleNodeClick}
              />
            )}

            {/* 交互式 10 类实体图例（点击可快捷筛选类型） */}
            {canvasNodes.length > 0 ? (
              <div className="kh-graph-legend">
                {includeDocuments ? (
                  <span className="kh-graph-legend-item">
                    <i
                      className="is-doc"
                      style={{ background: KG_DOC_NODE_COLOR }}
                    />
                    知识文档
                  </span>
                ) : null}
                {activeLegendTypes.map((type) => {
                  const active = entityType === type
                  return (
                    <button
                      type="button"
                      key={type}
                      className={`kh-graph-legend-btn ${active ? 'is-active' : ''}`}
                      onClick={() => {
                        const next = active ? undefined : type
                        setEntityType(next)
                        void loadOverview({ entityType: next })
                      }}
                    >
                      <i style={{ background: getEntityTypeColor(type) }} />
                      <span>{getEntityTypeLabel(type)}</span>
                    </button>
                  )
                })}
              </div>
            ) : null}

            {/* 视角控制悬浮按钮组 */}
            <div className="kh-graph-zoom">
              <Tooltip title="放大" placement="left">
                <Button
                  shape="circle"
                  size="small"
                  icon={<ZoomInOutlined />}
                  onClick={() => graphRef.current?.zoomIn()}
                />
              </Tooltip>
              <Tooltip title="缩小" placement="left">
                <Button
                  shape="circle"
                  size="small"
                  icon={<ZoomOutOutlined />}
                  onClick={() => graphRef.current?.zoomOut()}
                />
              </Tooltip>
              <Tooltip title="重置视角" placement="left">
                <Button
                  shape="circle"
                  size="small"
                  icon={<FullscreenExitOutlined />}
                  onClick={() => graphRef.current?.reset()}
                />
              </Tooltip>
              <Tooltip title="导出高清 PNG" placement="left">
                <Button
                  shape="circle"
                  size="small"
                  icon={<DownloadOutlined />}
                  onClick={() => graphRef.current?.exportPng()}
                />
              </Tooltip>
            </div>

            <div className="kh-graph-hint">
              滚轮缩放 · 拖拽平移 · 点击节点查看溯源
            </div>
          </div>
        </section>

        {/* 右栏：固定宽双态面板（未选中 = 概览统计；选中 = 实体/文档溯源检查器） */}
        <aside className="kh-graph-side">
          {!selectedNode ? (
            <>
              <div className="kh-graph-card">
                <h4 className="kh-graph-card-title">
                  <KhIcon name="graph" size={14} color="#2352a0" />
                  <span>图谱规模概览</span>
                </h4>
                <div className="kh-graph-stats">
                  <div>
                    <b>{canvasNodes.length}</b>
                    <span>当前画布节点</span>
                  </div>
                  <div>
                    <b>{canvasEdges.length}</b>
                    <span>当前关系边数</span>
                  </div>
                  <div>
                    <b>{data?.stats.documentCount ?? 0}</b>
                    <span>范围入图文档</span>
                  </div>
                  <div>
                    <b>{data?.stats.entityCount ?? 0}</b>
                    <span>范围知识实体</span>
                  </div>
                </div>
              </div>

              <div className="kh-graph-card">
                <h4 className="kh-graph-card-title">
                  <span>实体类型分布</span>
                  {entityType ? (
                    <button
                      type="button"
                      className="kh-link-btn kh-graph-card-action"
                      onClick={() => {
                        setEntityType(undefined)
                        void loadOverview({ entityType: undefined })
                      }}
                    >
                      清除筛选
                    </button>
                  ) : null}
                </h4>
                <EntityTypePie
                  data={data?.stats.entityTypes ?? []}
                  onSelectType={(type) => {
                    const next = entityType === type ? undefined : type
                    setEntityType(next)
                    void loadOverview({ entityType: next })
                  }}
                />
              </div>

              <div className="kh-graph-card kh-graph-card-grow">
                <h4 className="kh-graph-card-title">
                  <span>热门知识点 TOP 5</span>
                  <span className="kh-graph-card-sub">点击聚焦</span>
                </h4>
                {!(data?.topEntities.length) ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无核心实体"
                  />
                ) : (
                  <ul className="kh-graph-rank">
                    {data.topEntities.map((item, idx) => {
                      const meta = getEntityTypeMeta(item.type)
                      return (
                        <li key={item.name} className="kh-graph-rank-item">
                          <button
                            type="button"
                            className="kh-graph-rank-btn"
                            onClick={() =>
                              handleSelectTopEntity(item.name, item.type)
                            }
                          >
                            <span className="kh-rank">{idx + 1}</span>
                            <div className="kh-rank-body">
                              <div className="kh-rank-top">
                                <span className="kh-rank-name" title={item.name}>
                                  {item.name}
                                </span>
                                <span
                                  className="kh-entity-pill"
                                  style={{
                                    color: meta.color,
                                    background: meta.softBg,
                                  }}
                                >
                                  {meta.label}
                                </span>
                              </div>
                              <div className="kh-rank-sub">
                                关联 {item.relDegree ?? 0} 条 · 提及{' '}
                                {item.mentions ?? item.degree} 次
                              </div>
                            </div>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </>
          ) : selectedNode.kind === 'entity' ? (
            <div className="kh-graph-inspector">
              <div className="kh-graph-inspector-head">
                <Button
                  size="small"
                  type="text"
                  icon={<ArrowLeftOutlined />}
                  onClick={() => {
                    setSelectedNode(null)
                    setEntityDetail(null)
                  }}
                >
                  返回概览
                </Button>
                <span className="kh-graph-inspector-tag">实体溯源检查器</span>
              </div>

              <div className="kh-graph-inspector-body">
                {/* 实体头信息 */}
                <div className="kh-inspector-hero">
                  <div className="kh-inspector-title-row">
                    <h3>{selectedNode.name}</h3>
                    <span
                      className="kh-entity-pill"
                      style={{
                        color: getEntityTypeMeta(
                          entityDetail?.entity?.type || selectedNode.type,
                        ).color,
                        background: getEntityTypeMeta(
                          entityDetail?.entity?.type || selectedNode.type,
                        ).softBg,
                      }}
                    >
                      {getEntityTypeLabel(
                        entityDetail?.entity?.type || selectedNode.type,
                      )}
                    </span>
                  </div>

                  {entityDetail?.entity?.description ||
                  selectedNode.description ? (
                    <p className="kh-inspector-desc">
                      {entityDetail?.entity?.description ||
                        selectedNode.description}
                    </p>
                  ) : null}

                  {(entityDetail?.entity?.aliases?.length ?? 0) > 0 ? (
                    <div className="kh-inspector-aliases">
                      <span>别名：</span>
                      {entityDetail!.entity!.aliases.map((alias) => (
                        <Tag key={alias} style={{ margin: 0 }}>
                          {alias}
                        </Tag>
                      ))}
                    </div>
                  ) : null}

                  {entityDetail?.entity ? (
                    <div className="kh-inspector-metrics">
                      <span>跨 {entityDetail.entity.docCount} 篇文档</span>
                      <span>提及 {entityDetail.entity.mentions} 次</span>
                      <span>关联 {entityDetail.relations.length} 条</span>
                    </div>
                  ) : null}
                </div>

                {/* 一键探索与跨页联动操作 */}
                <div className="kh-inspector-actions">
                  <Button
                    size="small"
                    icon={<BranchesOutlined />}
                    loading={expanding}
                    onClick={() =>
                      void handleExpandNeighbors(selectedNode.name, 1)
                    }
                  >
                    展开 1 跳
                  </Button>
                  <Button
                    size="small"
                    icon={<BranchesOutlined />}
                    loading={expanding}
                    onClick={() =>
                      void handleExpandNeighbors(selectedNode.name, 2)
                    }
                  >
                    展开 2 跳
                  </Button>
                  <Button
                    size="small"
                    icon={<ApartmentOutlined />}
                    loading={expanding}
                    onClick={() => void handleFocusSubgraph(selectedNode.name)}
                  >
                    聚焦子图
                  </Button>
                  <Button
                    size="small"
                    icon={<SearchOutlined />}
                    onClick={() =>
                      navigate(
                        `/search?q=${encodeURIComponent(selectedNode.name)}`,
                      )
                    }
                  >
                    全文搜索
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<MessageOutlined />}
                    onClick={() =>
                      navigate(
                        `/chat?prompt=${encodeURIComponent(
                          `请结合知识库内容，详细介绍与「${selectedNode.name}」相关的核心规则、流程与注意事项。`,
                        )}`,
                      )
                    }
                  >
                    AI 问答
                  </Button>
                </div>

                {detailLoading ? (
                  <div className="kh-inspector-loading">
                    <Spin size="small" />
                    <span>正在加载关联关系与原文溯源...</span>
                  </div>
                ) : (
                  <>
                    {/* 按语义关系分组的关联实体 */}
                    <div className="kh-inspector-section">
                      <div className="kh-inspector-section-title">
                        关联关系（{entityDetail?.relations.length ?? 0}）
                      </div>
                      {!groupedRelations.length ? (
                        <div className="kh-inspector-empty">
                          当前范围内暂无语义关联边
                        </div>
                      ) : (
                        <div className="kh-rel-groups">
                          {groupedRelations.map(([relLabel, items]) => (
                            <div key={relLabel} className="kh-rel-group">
                              <div className="kh-rel-group-head">
                                <span className="kh-rel-badge">{relLabel}</span>
                                <span className="kh-rel-count">
                                  {items.length}
                                </span>
                              </div>
                              <div className="kh-rel-list">
                                {items.map((item) => (
                                  <button
                                    type="button"
                                    key={`${item.direction}-${item.relation}-${item.entity.name}`}
                                    className="kh-rel-row"
                                    onClick={() => void handleSelectNeighbor(item)}
                                  >
                                    <span className="kh-rel-dir">
                                      {item.direction === 'out' ? '→' : '←'}
                                    </span>
                                    <i
                                      className="kh-rel-dot"
                                      style={{
                                        background: getEntityTypeColor(
                                          item.entity.type,
                                        ),
                                      }}
                                    />
                                    <span
                                      className="kh-rel-name"
                                      title={item.entity.name}
                                    >
                                      {item.entity.name}
                                    </span>
                                    <span className="kh-rel-type">
                                      {getEntityTypeLabel(item.entity.type)}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 经 retrieve 权限过滤后的来源文档与原文片段 */}
                    <div className="kh-inspector-section">
                      <div className="kh-inspector-section-title">
                        原文溯源（{entityDetail?.sources.length ?? 0} 篇可见文档）
                      </div>
                      {!(entityDetail?.sources.length) ? (
                        <div className="kh-inspector-empty">
                          当前权限范围内未命中原文分块
                        </div>
                      ) : (
                        <div className="kh-source-list">
                          {entityDetail!.sources.map((src) => (
                            <div
                              key={src.documentId}
                              className="kh-source-doc-card"
                            >
                              <div className="kh-source-doc-head">
                                <Link
                                  className="kh-source-doc-title"
                                  title={src.title}
                                  to={`/documents/${src.documentId}`}
                                >
                                  <FileTextOutlined />
                                  <span>{src.title}</span>
                                </Link>
                                <Link
                                  className="kh-link-btn"
                                  style={{ fontSize: 12 }}
                                  to={`/documents/${src.documentId}`}
                                >
                                  查看原文档
                                </Link>
                              </div>
                              <div className="kh-source-chunks">
                                {src.chunks.map((chunk) => {
                                  const cleaned = formatChunkSnippet(
                                    chunk.content,
                                    chunk.heading,
                                  )
                                  const isLong = cleaned.length > 150
                                  const expanded = Boolean(
                                    expandedChunks[chunk.chunkId],
                                  )
                                  const text =
                                    isLong && !expanded
                                      ? `${cleaned.slice(0, 150)}…`
                                      : cleaned
                                  return (
                                    <div
                                      key={chunk.chunkId}
                                      className="kh-source-chunk"
                                    >
                                      {chunk.heading ? (
                                        <div className="kh-source-chunk-heading">
                                          {chunk.heading}
                                        </div>
                                      ) : null}
                                      <div className="kh-source-chunk-text">
                                        {text}
                                      </div>
                                      {isLong ? (
                                        <button
                                          type="button"
                                          className="kh-source-chunk-toggle"
                                          onClick={() =>
                                            setExpandedChunks((prev) => ({
                                              ...prev,
                                              [chunk.chunkId]: !expanded,
                                            }))
                                          }
                                        >
                                          {expanded ? '收起片段' : '展开全文'}
                                        </button>
                                      ) : null}
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="kh-graph-inspector">
              <div className="kh-graph-inspector-head">
                <Button
                  size="small"
                  type="text"
                  icon={<ArrowLeftOutlined />}
                  onClick={() => {
                    setSelectedNode(null)
                    setEntityDetail(null)
                  }}
                >
                  返回概览
                </Button>
                <span className="kh-graph-inspector-tag">文档节点详情</span>
              </div>

              <div className="kh-graph-inspector-body">
                <div className="kh-inspector-hero">
                  <div className="kh-inspector-title-row">
                    <h3>{selectedNode.name}</h3>
                    <Tag color="blue" style={{ margin: 0 }}>
                      知识文档
                    </Tag>
                  </div>
                  {selectedDocSummary?.summary || selectedNode.description ? (
                    <p className="kh-inspector-desc">
                      {selectedDocSummary?.summary || selectedNode.description}
                    </p>
                  ) : null}
                  {selectedDocSummary ? (
                    <div className="kh-inspector-metrics">
                      <span>{selectedDocSummary.entityCount} 个入图实体</span>
                      <span>{selectedDocSummary.chunkCount} 个知识分块</span>
                      {selectedDocSummary.updatedAt ? (
                        <span>
                          更新于 {formatTime(selectedDocSummary.updatedAt)}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {selectedDocSummary?.tags.length ? (
                    <div className="kh-inspector-aliases">
                      <span>标签：</span>
                      {selectedDocSummary.tags.map((tag) => (
                        <Tag key={tag} style={{ margin: 0 }}>
                          {tag}
                        </Tag>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="kh-inspector-actions">
                  {selectedDocSummary && focusedDocId !== selectedDocSummary.id ? (
                    <Button
                      size="small"
                      icon={<ApartmentOutlined />}
                      onClick={() => handleFocusDocument(selectedDocSummary)}
                    >
                      仅看本篇子图
                    </Button>
                  ) : focusedDocId ? (
                    <Button
                      size="small"
                      icon={<ArrowLeftOutlined />}
                      onClick={handleReturnToOverview}
                    >
                      返回全景图谱
                    </Button>
                  ) : null}

                  {selectedNode.documentId ? (
                    <Button
                      size="small"
                      type="primary"
                      icon={<FileTextOutlined />}
                      onClick={() =>
                        navigate(`/documents/${selectedNode.documentId}`)
                      }
                    >
                      查看原文档详情
                    </Button>
                  ) : null}

                  <Button
                    size="small"
                    icon={<MessageOutlined />}
                    onClick={() =>
                      navigate(
                        `/chat?prompt=${encodeURIComponent(
                          `请总结《${selectedNode.name}》的核心制度要点与关键流程。`,
                        )}`,
                      )
                    }
                  >
                    AI 问答
                  </Button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
