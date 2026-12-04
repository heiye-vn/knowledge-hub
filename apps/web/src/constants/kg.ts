import type { GraphViewScope } from '../types'

export interface KgEntityMeta {
  label: string
  color: string
  softBg: string
}

/** 10 类知识实体统一中文映射与配色（与后端 kg-schema.ts 保持一致） */
export const KG_ENTITY_META: Record<string, KgEntityMeta> = {
  ORGANIZATION: { label: '组织/部门', color: '#2352a0', softBg: '#eef3fa' },
  PERSON: { label: '人物/角色', color: '#d97706', softBg: '#fef3c7' },
  PROCESS: { label: '业务流程', color: '#0891b2', softBg: '#e0f2fe' },
  POLICY: { label: '政策/制度', color: '#b45309', softBg: '#f6efe2' },
  CONCEPT: { label: '核心概念', color: '#2f855a', softBg: '#e6f4ea' },
  DOCUMENT: { label: '引用文档', color: '#4f46e5', softBg: '#eef2ff' },
  PRODUCT: { label: '产品/系统', color: '#7c3aed', softBg: '#f3e8ff' },
  RESOURCE: { label: '资源/工具', color: '#0d9488', softBg: '#ccfbf1' },
  LOCATION: { label: '地点', color: '#be185d', softBg: '#fce7f3' },
  TIME: { label: '时间节点', color: '#64748b', softBg: '#f1f5f9' },
}

export const KG_ENTITY_TYPE_ORDER = [
  'ORGANIZATION',
  'PERSON',
  'PROCESS',
  'POLICY',
  'CONCEPT',
  'DOCUMENT',
  'PRODUCT',
  'RESOURCE',
  'LOCATION',
  'TIME',
] as const

export const KG_DOC_NODE_COLOR = '#1d4ed8'
export const KG_TAG_NODE_COLOR = '#7c3aed'
export const KG_DEFAULT_ENTITY_META: KgEntityMeta = {
  label: '核心概念',
  color: '#2f855a',
  softBg: '#e6f4ea',
}

/** 12 类语义关系统一中文映射（与后端 kg-schema.ts 保持一致） */
export const KG_RELATION_LABELS: Record<string, string> = {
  HAS_PART: '包含',
  BELONGS_TO: '属于',
  RELATED_TO: '关联',
  DEFINES: '定义',
  REQUIRES: '依赖/要求',
  USES: '使用',
  RESPONSIBLE_FOR: '负责',
  PARTICIPATES_IN: '参与',
  LOCATED_IN: '位于',
  OCCURS_AT: '发生于',
  CAUSES: '导致',
  CONFLICTS_WITH: '冲突/例外',
}

/** 顶栏数据范围切片选项 */
export const KG_VIEW_SCOPE_OPTIONS: Array<{
  value: GraphViewScope
  label: string
  hint: string
}> = [
  { value: 'all', label: '全部可见', hint: '公开文档、所在团队文档与我的文档' },
  { value: 'public', label: '公开知识库', hint: '全员可见的公开已发布文档' },
  { value: 'team', label: '团队空间', hint: '我所在团队的内部已发布文档' },
  { value: 'mine', label: '我的文档', hint: '我创建的已发布文档' },
]

export function getEntityTypeMeta(type?: string | null): KgEntityMeta {
  const key = (type || '').trim().toUpperCase()
  return KG_ENTITY_META[key] || KG_DEFAULT_ENTITY_META
}

export function getEntityTypeLabel(type?: string | null): string {
  if (!type) return KG_DEFAULT_ENTITY_META.label
  const key = type.trim().toUpperCase()
  return KG_ENTITY_META[key]?.label || type
}

export function getEntityTypeColor(type?: string | null): string {
  return getEntityTypeMeta(type).color
}

export function getRelationLabel(relation?: string | null): string {
  if (!relation) return '关联'
  const key = relation.trim().toUpperCase()
  return KG_RELATION_LABELS[key] || relation
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

/**
 * 将含原生 HTML 表格或 Markdown 标题符号的原文分块整理为易读纯文本，
 * 避免在窄侧栏中直接暴露 <table>/<tr>/<td> 标签源码。
 */
export function formatChunkSnippet(
  raw: string,
  heading?: string | null,
): string {
  if (!raw) return ''

  let text = raw.replace(/\r\n/g, '\n')

  // 整块 HTML 表格统一规整：两列键值行输出「字段：值」，多列行输出「A | B | C」，行间不插入多余空行
  text = text.replace(/<table[^>]*>[\s\S]*?<\/table>/gi, (tableHtml) => {
    const rows = [...tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
      .map((rowMatch) => {
        const inner = rowMatch[1]
        const kvMatch = inner.match(
          /^\s*<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>\s*$/i,
        )
        if (kvMatch) {
          const k = kvMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
          const v = kvMatch[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
          return k && v ? `${k}：${v}` : k || v
        }
        const cells = [...inner.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
          .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
        return cells.join(' | ')
      })
      .filter(Boolean)
    return rows.length ? `\n${rows.join('\n')}\n` : '\n'
  })

  // 兜底：若分块被截断导致残缺 <tr> 片段没有闭合 </table>
  text = text.replace(
    /<tr[^>]*>\s*<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi,
    (_m, k: string, v: string) =>
      `${k.replace(/<[^>]+>/g, '').trim()}：${v.replace(/<[^>]+>/g, '').trim()}\n`,
  )
  text = text.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_m, inner: string) => {
    const cells = [...inner.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
      .map((match) => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    return cells.length ? `${cells.join(' | ')}\n` : ''
  })

  // 清理剩余 HTML 标签并还原常见实体
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|table|tbody|thead)>/gi, '\n')
    .replace(/<[^>]+>/g, '')

  text = decodeHtmlEntities(text)

  const normalizedHeading = (heading ?? '').trim()
  const lines = text
    .split('\n')
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/[ \t]+/g, ' ').trim())
    .filter((line, idx, arr) => {
      if (!line) return idx > 0 && arr[idx - 1] !== ''
      return true
    })

  // 首行若与分块 heading 完全重复则去重，减少窄栏冗余
  if (normalizedHeading && lines[0] === normalizedHeading) {
    lines.shift()
    while (lines.length && !lines[0]) lines.shift()
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
