import { del, get, patch, post, put, request, requestAuditExport } from './client'
import type {
  AuthUser,
  AuditLogFilterQuery,
  AuditLogItem,
  AuditLogPageQuery,
  AuditLogPageResult,
  CategoryNode,
  CategoryStatItem,
  ChatMessage,
  ChatResult,
  ChatSession,
  ChunkHit,
  CommentItem,
  DocumentChunksResponse,
  DocumentItem,
  DocumentOverviewStats,
  DocumentSearchRequest,
  DocumentSearchResult,
  DocumentVersionDetail,
  DocumentVersionSummary,
  GraphCoverage,
  GraphEdge,
  GraphEntityDetail,
  GraphHit,
  GraphNode,
  GraphOrphanSyncResult,
  GraphOverview,
  GraphSubgraph,
  GraphViewScope,
  ImportTaskView,
  IndexOutboxStats,
  KgBuildEnqueueResult,
  LoginResult,
  MemoryItem,
  NotificationItem,
  PageResult,
  PermissionNode,
  RagReindexResult,
  ReviewTask,
  RoleItem,
  SearchMode,
  ShareDocument,
  ShareLink,
  SharePreview,
  TaskStatusView,
  TeamItem,
  TeamTreeNode,
  TransferDocumentResult,
  UserReviewScopesResult,
  UserStats,
  UserVO,
  ViewTrendPoint,
  VisibilityPatrolResult,
} from '../types'

export const authApi = {
  login: (username: string, password: string) =>
    post<LoginResult>('/auth/login', { username, password }),
  me: () => get<AuthUser>('/auth/me'),
  logout: () => post<{ message: string }>('/auth/logout'),
}

export const documentApi = {
  list: (query: Record<string, string | number | boolean | undefined>) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    return get<PageResult<DocumentItem>>(`/documents${qs ? `?${qs}` : ''}`)
  },
  get: (id: string) => get<DocumentItem>(`/documents/${id}`),
  chunks: (id: string) =>
    get<DocumentChunksResponse>(`/documents/${id}/chunks`),
  create: (body: Record<string, unknown>) => post<DocumentItem>('/documents', body),
  update: (id: string, body: Record<string, unknown>) =>
    patch<DocumentItem>(`/documents/${id}`, body),
  remove: (id: string) => del<{ affected?: number }>(`/documents/${id}`),
  publish: (id: string) => put<DocumentItem>(`/documents/${id}/publish`),
  archive: (id: string) => put<DocumentItem>(`/documents/${id}/archive`),
  /** 分类占比统计（只统计当前用户可见文档，未分类归入 null） */
  statsByCategory: () => get<CategoryStatItem[]>('/documents/stats/categories'),
  /** 可见范围内全库概览（首页统计卡；与分类占比同口径） */
  statsOverview: () =>
    get<DocumentOverviewStats>('/documents/stats/overview'),
  /** 访问趋势（近 N 天按日聚合，后端补零，1–30 天） */
  viewTrend: (days = 7) =>
    get<ViewTrendPoint[]>(`/documents/stats/views?days=${days}`),
  saveDraft: (id: string) => put<DocumentItem>(`/documents/${id}/save-draft`),
  transferOwnership: (
    id: string,
    body: { targetAuthorId: string; reason?: string },
  ) => post<TransferDocumentResult>(`/documents/${id}/transfer`, body),
  uploadParse: (form: FormData, signal?: AbortSignal) =>
    request<ImportTaskView>('/documents/upload/parse', {
      method: 'POST', body: form, signal,
    }),
  imports: (signal?: AbortSignal) =>
    request<{ items: ImportTaskView[] }>('/documents/imports', { signal, cache: 'no-store' }),
  importTask: (id: string, signal?: AbortSignal) =>
    request<ImportTaskView>(`/documents/imports/${encodeURIComponent(id)}`, { signal, cache: 'no-store' }),
  retryImport: (id: string, signal?: AbortSignal) =>
    request<ImportTaskView>(`/documents/imports/${encodeURIComponent(id)}/retry`, { method: 'POST', signal }),
  dismissImport: (id: string) =>
    del<{ dismissed: number }>(`/documents/imports/${encodeURIComponent(id)}`),
  dismissImports: () => del<{ dismissed: number }>('/documents/imports'),
  reviewTasks: (query: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    return get<PageResult<ReviewTask>>(
      `/documents/reviews/tasks${qs ? `?${qs}` : ''}`,
    )
  },
  pendingCount: () => get<number>('/documents/reviews/tasks/pending-count'),
  approve: (taskId: string, reviewComment?: string) =>
    post<DocumentItem>(`/documents/reviews/tasks/${taskId}/approve`, {
      reviewComment,
    }),
  reject: (taskId: string, reviewComment: string) =>
    post<DocumentItem>(`/documents/reviews/tasks/${taskId}/reject`, {
      reviewComment,
    }),
  withdrawReview: (id: string) =>
    post<{ id: string; status: number; reviewId: string | null }>(
      `/documents/${id}/reviews/withdraw`,
    ),
  currentReview: (id: string) =>
    get<ReviewTask | null>(`/documents/${id}/reviews/current`),
  reviewHistory: (id: string) =>
    get<ReviewTask[]>(`/documents/${id}/reviews/history`),
  toggleLike: (id: string) =>
    post<{ liked: boolean; likeCount: number }>(`/documents/${id}/likes`),
  toggleFavorite: (id: string) =>
    post<{ favorited: boolean; favouriteCount: number }>(
      `/documents/${id}/favorites`,
    ),
  comments: (id: string) => get<CommentItem[]>(`/documents/${id}/comments`),
  addComment: (id: string, content: string, parentId?: string) =>
    post<{ comment: CommentItem; commentCount: number }>(
      `/documents/${id}/comments`,
      { content, parentId },
    ),
  removeComment: (id: string, commentId: string) =>
    del<{ commentCount: number }>(`/documents/${id}/comments/${commentId}`),
  shares: (id: string) => get<ShareLink[]>(`/documents/${id}/shares`),
  createShare: (id: string, body: { password?: string; expireDays?: number }) =>
    post<ShareLink>(`/documents/${id}/shares`, body),
  revokeShare: (id: string, shareId: string) =>
    del<{ id: string }>(`/documents/${id}/shares/${shareId}`),
  versions: (id: string) =>
    get<DocumentVersionSummary[]>(`/documents/${id}/versions`),
  version: (id: string, versionId: string) =>
    get<DocumentVersionDetail>(`/documents/${id}/versions/${versionId}`),
  restoreVersion: (id: string, versionId: string) =>
    post<DocumentItem>(`/documents/${id}/versions/${versionId}/restore`),
}

export const categoryApi = {
  tree: () => get<CategoryNode[]>('/categories/tree'),
  create: (body: {
    name: string
    parentId?: string
    sort?: number
    description?: string
  }) => post<CategoryNode>('/categories', body),
  update: (
    id: string,
    body: {
      name?: string
      parentId?: string
      sort?: number
      description?: string
    },
  ) => put<CategoryNode>(`/categories/${id}`, body),
  remove: (id: string) => del<{ id: string }>(`/categories/${id}`),
}

export const favoriteApi = {
  list: (page = 1, pageSize = 20) =>
    get<PageResult<DocumentItem>>(`/favorites?page=${page}&pageSize=${pageSize}`),
}

export const shareApi = {
  preview: (code: string) => get<SharePreview>(`/shares/${code}`),
  access: (code: string, password?: string) =>
    post<ShareDocument>(`/shares/${code}/access`, { password }),
}

export const notificationApi = {
  list: (page = 1, pageSize = 20) =>
    get<PageResult<NotificationItem>>(
      `/notifications?page=${page}&pageSize=${pageSize}`,
    ),
  unreadCount: () => get<{ count: number }>('/notifications/unread-count'),
  markRead: (id: string) => post<NotificationItem>(`/notifications/${id}/read`),
  markAllRead: () => post<{ ok: boolean }>('/notifications/read-all'),
  broadcast: (body: { title: string; content: string; userIds?: string[] }) =>
    post<{ count: number }>('/notifications/broadcast', body),
}

export const searchApi = {
  /** 文档全文搜索（对齐主项目 POST /search/documents） */
  search: (body: DocumentSearchRequest) =>
    post<DocumentSearchResult>('/search/documents', body),
}

export const aiApi = {
  chat: (content: string, topK = 5, sessionId?: string) =>
    post<ChatResult>('/ai/chat', { content, topK, sessionId }),
  /** 纯语义/混合检索（对齐主项目 POST /search，支持三种模式；不落会话） */
  ragSearch: (query: string, topK = 8, mode: SearchMode = 'hybrid') =>
    post<ChunkHit[]>('/search', { query, topK, mode }),
  /** 本人会话分页，最近活跃在前 */
  sessions: (page = 1, pageSize = 50) =>
    get<PageResult<ChatSession>>(`/ai/sessions?page=${page}&pageSize=${pageSize}`),
  /** 新建空会话 */
  createSession: () => post<ChatSession>('/ai/sessions', {}),
  /** 会话历史消息，时间正序 */
  messages: (id: string) => get<ChatMessage[]>(`/ai/sessions/${id}/messages`),
  renameSession: (id: string, title: string) =>
    patch<ChatSession>(`/ai/sessions/${id}`, { title }),
  removeSession: (id: string) => del<{ message: string }>(`/ai/sessions/${id}`),
}

/**
 * 长期记忆治理（feat-v22）
 *
 * session 层必须带 sessionId：后端拿不到 run_id 过滤条件时会返回空页，
 * 而不是退化成「该用户全部记忆」——漏传只会少看，不会看到别人的或跨层的。
 */
export const memoryApi = {
  list: (layer: 'user' | 'session', page = 1, pageSize = 20, sessionId?: string) => {
    const params = new URLSearchParams({
      layer,
      page: String(page),
      pageSize: String(pageSize),
    })
    if (sessionId) params.set('sessionId', sessionId)
    return get<PageResult<MemoryItem>>(`/ai/memory?${params.toString()}`)
  },
  /** Mem0 的记忆 id 是外部字符串，必须转义后再拼进路径 */
  remove: (id: string) =>
    del<{ message: string }>(`/ai/memory/${encodeURIComponent(id)}`),
  /** 清空全部（含各会话上下文），不可恢复 */
  clearAll: () => del<{ message: string }>('/ai/memory'),
}

export const graphApi = {
  /** 全景图谱（核心骨架、视图切片、单篇下钻与文档图层开关） */
  overview: (query: {
    scope?: GraphViewScope
    categoryId?: string
    documentId?: string
    keyword?: string
    entityType?: string
    from?: string
    to?: string
    includeDocuments?: boolean
    entityLimit?: number
    docLimit?: number
  }) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    return get<GraphOverview>(`/kg/overview${qs ? `?${qs}` : ''}`)
  },
  /** 实体详情与原文溯源（关系列表 + 权限过滤后的 DocumentChunk 原文片段） */
  entityDetail: (query: {
    name: string
    scope?: GraphViewScope
    categoryId?: string
    documentId?: string
    chunkLimit?: number
    relationLimit?: number
  }) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    return get<GraphEntityDetail>(`/kg/entity-detail?${params}`)
  },
  /** 实体 1~2 跳邻居子图展开 */
  subgraph: (query: {
    name: string
    hops?: 1 | 2
    limit?: number
    scope?: GraphViewScope
    categoryId?: string
    documentId?: string
  }) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    return get<GraphSubgraph>(`/kg/subgraph?${params}`)
  },
  /** 当前权限与视图切片的入图覆盖率 */
  coverage: (query?: { scope?: GraphViewScope; categoryId?: string }) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    return get<GraphCoverage>(`/kg/coverage${qs ? `?${qs}` : ''}`)
  },
  /** 管理员：触发全量或指定文档重建图谱 */
  build: (documentIds?: string[]) =>
    post<KgBuildEnqueueResult>(
      '/kg/build',
      documentIds?.length ? { documentIds } : {},
    ),
  /** 管理员：清理 Neo4j 孤儿节点 */
  syncOrphans: () => post<GraphOrphanSyncResult>('/kg/sync-orphans', {}),
  search: (keyword: string, limit = 50) => {
    const params = new URLSearchParams({ keyword, limit: String(limit) })
    return get<GraphHit[]>(`/kg/search?${params}`)
  },
  nodes: (type?: string, limit = 80) => {
    const params = new URLSearchParams({ limit: String(limit) })
    if (type) params.set('type', type)
    return get<GraphNode[]>(`/kg/nodes?${params}`)
  },
  edges: (limit = 120) => get<GraphEdge[]>(`/kg/edges?limit=${limit}`),
}

/** 异步队列任务状态查询（GET /tasks/:taskId，供管理员查看 KG / RAG 重建进度） */
export const taskApi = {
  status: (taskId: string) =>
    get<TaskStatusView>(`/tasks/${encodeURIComponent(taskId)}`),
}

export const userApi = {
  stats: () => get<UserStats>('/users/me/stats'),
  updateMe: (body: { realName?: string; email?: string; avatar?: string }) =>
    put<UserVO>('/users/me', body),
  changePassword: (oldPassword: string, newPassword: string) =>
    put<{ message: string }>('/users/password/change', {
      oldPassword,
      newPassword,
    }),
  page: (query: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    return get<PageResult<UserVO>>(`/users/page?${params}`)
  },
  create: (body: Record<string, unknown>) => post<UserVO>('/users', body),
  update: (id: string, body: Record<string, unknown>) =>
    put<UserVO>(`/users/${id}`, body),
  remove: (id: string) => del<{ message: string }>(`/users/${id}`),
  resetPassword: (id: string, newPassword: string) =>
    put<{ message: string }>(`/users/${id}/password/reset`, { newPassword }),
  getRoles: (id: string) =>
    get<{ userId: string; roleCodes: string[] }>(`/users/${id}/roles`),
  assignRoles: (id: string, roleCodes: string[]) =>
    put<{ userId: string; roleCodes: string[] }>(`/users/${id}/roles`, {
      roleCodes,
    }),
  getPermissions: (id: string) =>
    get<{
      userId: string
      permissionCodes: string[]
      directPermissionIds: string[]
    }>(`/users/${id}/permissions`),
  assignPermissions: (id: string, permissionIds: string[]) =>
    put<{ userId: string; permissionIds: string[] }>(
      `/users/${id}/permissions`,
      { permissionIds },
    ),
  getReviewScopes: (id: string) =>
    get<UserReviewScopesResult>(`/users/${id}/review-scopes`),
  updateReviewScopes: (
    id: string,
    items: Array<{ scopeType: 1 | 2; scopeId: string; includeChildren: boolean }>,
  ) =>
    put<UserReviewScopesResult>(`/users/${id}/review-scopes`, { items }),
}

export const roleApi = {
  list: () => get<RoleItem[]>('/roles/list'),
  create: (body: { roleName: string; roleCode: string; description?: string }) =>
    post<RoleItem>('/roles', body),
  update: (id: string, body: Record<string, unknown>) =>
    put<RoleItem>(`/roles/${id}`, body),
  remove: (id: string) => del<{ message: string }>(`/roles/${id}`),
  permissions: (id: string) =>
    get<{ roleId: string; permissionIds: string[] }>(`/roles/${id}/permissions`),
  assignPermissions: (id: string, permissionIds: string[]) =>
    put<{ roleId: string; permissionIds: string[] }>(
      `/roles/${id}/permissions`,
      {
        permissionIds,
      },
    ),
}

export const permissionApi = {
  tree: () => get<PermissionNode[]>('/permissions/tree'),
}

export const teamApi = {
  page: (query: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    return get<PageResult<TeamItem>>(`/teams/page?${params}`)
  },
  tree: () => get<TeamTreeNode[]>('/teams/tree'),
  mine: () => get<TeamItem[]>('/teams/mine'),
  create: (body: Record<string, unknown>) => post<TeamItem>('/teams', body),
  update: (id: string, body: Record<string, unknown>) =>
    put<TeamItem>(`/teams/${id}`, body),
  remove: (id: string) => del<{ message: string }>(`/teams/${id}`),
  members: (id: string) => get<unknown[]>(`/teams/${id}/members`),
  addMembers: (id: string, userIds: string[]) =>
    post<unknown>(`/teams/${id}/members`, { userIds }),
  removeMembers: (id: string, userIds: string[]) =>
    del<unknown>(`/teams/${id}/members`, { userIds }),
}

export const indexingApi = {
  reindex: (documentIds?: string[]) =>
    post<RagReindexResult>(
      '/rag/reindex',
      documentIds?.length ? { documentIds } : {},
    ),
  outboxStats: () => get<IndexOutboxStats>('/indexing/outbox/stats'),
  runPatrol: () => post<VisibilityPatrolResult>('/indexing/patrol/run'),
}

function buildAuditQueryString(
  query: AuditLogPageQuery | AuditLogFilterQuery = {},
): string {
  const params = new URLSearchParams()
  if (query.action?.trim()) params.set('action', query.action.trim())
  if (query.actorId?.trim()) params.set('actorId', query.actorId.trim())
  if (query.targetId?.trim()) params.set('targetId', query.targetId.trim())
  if (query.ip?.trim()) params.set('ip', query.ip.trim())
  if (query.from) params.set('from', query.from)
  if (query.to) params.set('to', query.to)
  if ('page' in query && query.page !== undefined) {
    params.set('page', String(query.page))
  }
  if ('pageSize' in query && query.pageSize !== undefined) {
    params.set('pageSize', String(query.pageSize))
  }
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

/** 审计日志（首页「近期操作记录」；管理员看全部，普通用户只看自己的） */
export const auditApi = {
  recent: (limit = 10) => get<AuditLogItem[]>(`/audit/logs?limit=${limit}`),
  page: (query: AuditLogPageQuery = {}) =>
    get<AuditLogPageResult>(`/audit/logs/page${buildAuditQueryString(query)}`),
  exportCsv: (query: AuditLogFilterQuery = {}) =>
    requestAuditExport(`/audit/logs/export${buildAuditQueryString(query)}`),
}
