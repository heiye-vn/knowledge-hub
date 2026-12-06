import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { echarts, type EChartsInstance, type EChartsOption } from '../lib/echarts'
import {
  KG_DOC_NODE_COLOR,
  KG_TAG_NODE_COLOR,
  getEntityTypeColor,
  getEntityTypeLabel,
  getRelationLabel,
} from '../constants/kg'
import type { GraphViewEdge, GraphViewNode } from '../types'
import { escapeHtml } from '../utils'

export type GraphLayoutMode = 'force' | 'circular'

export interface ForceGraphRef {
  zoomIn: () => void
  zoomOut: () => void
  reset: () => void
  exportPng: (filename?: string) => void
  focusNode: (nodeId: string) => void
}

interface ForceGraphProps {
  nodes: GraphViewNode[]
  edges: GraphViewEdge[]
  onNodeClick?: (node: GraphViewNode) => void
  loading?: boolean
  /** 对话框内的小画布：放大节点、显示全部标签、加大斥力 */
  compact?: boolean
  /** 布局模式：力导向（默认）或环形布局 */
  layout?: GraphLayoutMode
  /** 当前选中节点 ID（高亮外框） */
  selectedNodeId?: string | null
  /** 是否在关系边上直接显示中文语义标签 */
  showEdgeLabels?: boolean
}

function getNodeColor(node: GraphViewNode): string {
  if (node.kind === 'document') return KG_DOC_NODE_COLOR
  if (node.kind === 'tag') return KG_TAG_NODE_COLOR
  return getEntityTypeColor(node.type)
}

function getNodeSymbol(node: GraphViewNode): string {
  if (node.kind === 'document') return 'roundRect'
  if (node.kind === 'tag') return 'diamond'
  return 'circle'
}

export const ForceGraph = forwardRef<ForceGraphRef, ForceGraphProps>(
  (
    {
      nodes,
      edges,
      onNodeClick,
      loading,
      compact = false,
      layout = 'force',
      selectedNodeId = null,
      showEdgeLabels,
    },
    ref,
  ) => {
    const containerRef = useRef<HTMLDivElement>(null)
    const chartRef = useRef<EChartsInstance | null>(null)
    const onNodeClickRef = useRef(onNodeClick)
    const nodesRef = useRef(nodes)
    const highlightedIdxRef = useRef<number | null>(null)
    onNodeClickRef.current = onNodeClick
    nodesRef.current = nodes

    useImperativeHandle(ref, () => ({
      zoomIn: () => {
        const chart = chartRef.current
        if (!chart) return
        const currentOption = chart.getOption() as EChartsOption
        const series = Array.isArray(currentOption.series)
          ? currentOption.series[0]
          : currentOption.series
        if (series && typeof series === 'object' && 'zoom' in series) {
          const currentZoom = (series.zoom as number) || 1
          chart.setOption({
            series: [{ zoom: Math.min(currentZoom * 1.25, 5) }],
          })
        }
      },
      zoomOut: () => {
        const chart = chartRef.current
        if (!chart) return
        const currentOption = chart.getOption() as EChartsOption
        const series = Array.isArray(currentOption.series)
          ? currentOption.series[0]
          : currentOption.series
        if (series && typeof series === 'object' && 'zoom' in series) {
          const currentZoom = (series.zoom as number) || 1
          chart.setOption({
            series: [{ zoom: Math.max(currentZoom * 0.8, 0.25) }],
          })
        }
      },
      reset: () => {
        const chart = chartRef.current
        if (!chart) return
        chart.setOption({
          series: [{ zoom: 1, center: undefined }],
        })
      },
      exportPng: (filename = 'knowledge-graph.png') => {
        const chart = chartRef.current
        if (!chart) return
        const url = chart.getDataURL({
          type: 'png',
          pixelRatio: 2,
          backgroundColor: '#faf9f5',
        })
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        a.click()
      },
      focusNode: (nodeId: string) => {
        const chart = chartRef.current
        if (!chart) return
        const idx = nodesRef.current.findIndex((item) => item.id === nodeId)
        if (idx < 0) return
        if (highlightedIdxRef.current !== null) {
          chart.dispatchAction({
            type: 'downplay',
            seriesIndex: 0,
            dataIndex: highlightedIdxRef.current,
          })
        }
        highlightedIdxRef.current = idx
        chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: idx })
      },
    }))

    // 初始化 ECharts 实例与事件监听（不随回调变化重建实例）
    useEffect(() => {
      if (!containerRef.current) return
      const chart = echarts.init(containerRef.current)
      chartRef.current = chart

      chart.on('click', 'series.graph', (params) => {
        if (params.dataType === 'node' && params.data) {
          const raw = (params.data as { rawNode?: GraphViewNode }).rawNode
          if (raw && onNodeClickRef.current) {
            onNodeClickRef.current(raw)
          }
        }
      })

      const resizeObserver = new ResizeObserver(() => {
        chart.resize()
      })
      resizeObserver.observe(containerRef.current)

      return () => {
        resizeObserver.disconnect()
        chart.dispose()
        chartRef.current = null
      }
    }, [])

    // 数据驱动渲染拓扑
    useEffect(() => {
      const chart = chartRef.current
      if (!chart) return

      if (loading) {
        chart.showLoading({
          text: '图谱数据加载中...',
          color: '#2352a0',
          textColor: '#5a6577',
          maskColor: 'rgba(250, 249, 245, 0.72)',
        })
        return
      }

      chart.hideLoading()

      const degreeMap = new Map<string, number>()
      for (const edge of edges) {
        degreeMap.set(edge.source, (degreeMap.get(edge.source) || 0) + 1)
        degreeMap.set(edge.target, (degreeMap.get(edge.target) || 0) + 1)
      }

      const displayEdgeLabels =
        showEdgeLabels !== undefined
          ? showEdgeLabels
          : !compact && edges.length <= 65

      const chartNodes = nodes.map((n) => {
        const localDegree = degreeMap.get(n.id) || 0
        const metricWeight = Math.max(
          localDegree,
          n.relDegree ?? 0,
          Math.min(n.mentions ?? 0, 8),
        )
        const isDoc = n.kind === 'document'
        const isSelected = Boolean(selectedNodeId && n.id === selectedNodeId)
        const baseSize =
          (isDoc ? 28 : n.kind === 'tag' ? 18 : 20) * (compact ? 1.15 : 1)
        const size = Math.min(
          baseSize + Math.round(Math.sqrt(metricWeight) * 6),
          compact ? 54 : 52,
        )
        const color = getNodeColor(n)
        const showLabel =
          compact ||
          isSelected ||
          isDoc ||
          nodes.length <= 45 ||
          localDegree >= 2

        return {
          id: n.id,
          name: n.name,
          symbol: getNodeSymbol(n),
          symbolSize: isSelected ? Math.min(size + 6, 58) : size,
          itemStyle: {
            color,
            borderColor: isSelected ? '#1b2a41' : '#ffffff',
            borderWidth: isSelected ? 3.5 : 2,
            shadowColor: isSelected
              ? 'rgba(35, 82, 160, 0.36)'
              : 'rgba(27, 42, 65, 0.12)',
            shadowBlur: isSelected ? 14 : 6,
          },
          label: {
            show: showLabel,
            position: 'bottom' as const,
            formatter: '{b}',
            fontSize: compact ? (isDoc ? 13 : 12) : isSelected ? 12.5 : isDoc ? 12 : 11,
            fontWeight: isSelected || isDoc ? 600 : 400,
            color: isSelected ? '#1b2a41' : '#263244',
            width: compact ? 96 : 124,
            overflow: 'truncate' as const,
            ellipsis: '…',
          },
          rawNode: n,
        }
      })

      const chartLinks = edges.map((e) => {
        const relationLabel = getRelationLabel(e.relation)
        const weight = typeof e.weight === 'number' ? e.weight : 0.6
        let isDashed = false
        let color = '#94a3b8'
        let curveness = 0.14
        let width = 1.4

        if (e.kind === 'mentions') {
          color = 'rgba(29, 78, 216, 0.45)'
          isDashed = true
          curveness = 0.1
          width = 1.2
        } else if (e.kind === 'tagged') {
          color = 'rgba(124, 58, 237, 0.45)'
          isDashed = true
          curveness = 0.08
          width = 1.1
        } else if (e.kind === 'related') {
          const isFallback =
            (e.relation || '').trim().toUpperCase() === 'RELATED_TO' ||
            e.relation === '关联'
          color = isFallback ? '#cbd5e1' : '#7b8fa8'
          isDashed = isFallback
          curveness = layout === 'circular' ? 0.22 : 0.16
          width = isFallback ? 1.1 : Math.min(1.2 + weight * 1.4, 2.6)
        }

        return {
          source: e.source,
          target: e.target,
          value: weight,
          rawRelation: relationLabel,
          rawEdge: e,
          label: {
            show: displayEdgeLabels && e.kind === 'related',
            formatter: relationLabel,
            fontSize: 10,
            color: '#64748b',
            backgroundColor: 'rgba(250, 249, 245, 0.84)',
            padding: [1, 4],
            borderRadius: 3,
          },
          lineStyle: {
            color,
            width,
            type: (isDashed ? 'dashed' : 'solid') as 'dashed' | 'solid',
            curveness,
          },
        }
      })

      const forceRepulsion = compact
        ? 260
        : nodes.length > 50
          ? 340
          : nodes.length > 25
            ? 280
            : 240

      const option: EChartsOption = {
        tooltip: {
          trigger: 'item',
          confine: true,
          backgroundColor: 'rgba(255, 255, 255, 0.96)',
          borderColor: '#e6e3d8',
          borderWidth: 1,
          textStyle: { color: '#1f2937' },
          formatter: (params: unknown) => {
            const p = params as
              | {
                  dataType: 'node'
                  data: {
                    name?: string
                    rawNode?: GraphViewNode
                  }
                }
              | {
                  dataType: 'edge'
                  data: {
                    rawRelation?: string
                    value?: number
                    rawEdge?: GraphViewEdge
                  }
                }

            if (p.dataType === 'node' && p.data?.rawNode) {
              const node = p.data.rawNode
              const kindLabel =
                node.kind === 'document'
                  ? '知识文档'
                  : node.kind === 'tag'
                    ? '标签'
                    : getEntityTypeLabel(node.type)
              const metrics: string[] = []
              if (typeof node.docCount === 'number' && node.docCount > 0) {
                metrics.push(`跨 ${node.docCount} 篇文档`)
              }
              if (typeof node.mentions === 'number' && node.mentions > 0) {
                metrics.push(`提及 ${node.mentions} 次`)
              }
              if (typeof node.relDegree === 'number' && node.relDegree > 0) {
                metrics.push(`关联 ${node.relDegree} 条`)
              }
              return `<div style="font-size:12px;max-width:280px;line-height:1.5;">
                <div style="font-weight:600;color:#1b2a41;margin-bottom:3px;">${escapeHtml(node.name)}</div>
                <div style="color:#5a6577;">类型：${escapeHtml(kindLabel)}${metrics.length ? ` · ${escapeHtml(metrics.join(' / '))}` : ''}</div>
                ${node.description ? `<div style="margin-top:4px;color:#374151;white-space:normal;">${escapeHtml(node.description)}</div>` : ''}
              </div>`
            }
            if (p.dataType === 'edge' && p.data) {
              const weightStr =
                typeof p.data.value === 'number' && p.data.rawEdge?.kind === 'related'
                  ? `（置信度 ${Math.round(p.data.value * 100)}%）`
                  : ''
              return `<div style="font-size:12px;">关系：<b>${escapeHtml(p.data.rawRelation || '关联')}</b>${escapeHtml(weightStr)}</div>`
            }
            return ''
          },
        },
        series: [
          {
            type: 'graph',
            layout,
            animation: false,
            data: chartNodes,
            links: chartLinks,
            roam: true,
            draggable: true,
            scaleLimit: { min: 0.25, max: 4 },
            edgeSymbol: ['none', 'arrow'],
            edgeSymbolSize: [0, 7],
            emphasis: {
              focus: 'adjacency',
              lineStyle: {
                width: 3,
              },
              edgeLabel: {
                show: true,
                fontSize: 11,
                fontWeight: 600,
                color: '#1b2a41',
              },
            },
            circular: {
              rotateLabel: true,
            },
            force: {
              repulsion: forceRepulsion,
              edgeLength: compact ? [80, 140] : [90, 170],
              gravity: compact ? 0.08 : 0.09,
              friction: compact ? 0.7 : 0.62,
              layoutAnimation: true,
            },
            labelLayout: {
              hideOverlap: true,
            },
          },
        ],
      }

      if (!selectedNodeId && highlightedIdxRef.current !== null) {
        chart.dispatchAction({
          type: 'downplay',
          seriesIndex: 0,
          dataIndex: highlightedIdxRef.current,
        })
        highlightedIdxRef.current = null
        chart.clear()
      }
      chart.setOption(option, true)
    }, [nodes, edges, loading, compact, layout, selectedNodeId, showEdgeLabels])

    // 取消选中节点时清除 ECharts 邻接淡化态，恢复全图清晰展示
    useEffect(() => {
      const chart = chartRef.current
      if (!chart || loading) return
      if (!selectedNodeId && highlightedIdxRef.current !== null) {
        chart.dispatchAction({
          type: 'downplay',
          seriesIndex: 0,
          dataIndex: highlightedIdxRef.current,
        })
        highlightedIdxRef.current = null
      }
    }, [selectedNodeId, loading])

    return (
      <div
        className="kh-force-wrap"
        ref={containerRef}
        style={{ width: '100%', height: '100%' }}
      />
    )
  },
)
