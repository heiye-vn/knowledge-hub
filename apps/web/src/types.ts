export interface AuthUser {
  userId: string
  username: string
  realName?: string | null
  email?: string | null
  avatar?: string | null
  roles: string[]
  permissions: string[]
  teamIds?: string[]
}

export interface LoginResult {
  accessToken: string
  refreshToken: string
  tokenType: 'Bearer'
  expiresIn: number
  userInfo: AuthUser
}

export interface PageResult<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface ImportTaskView {
  id: string
  fileName: string
  state: 'queued' | 'processing' | 'completed' | 'failed'
  stage: string
  documentId: string | null
  warnings: string[]
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface DocumentItem {
  id: string
  title: string
  summary?: string | null
  content?: string
  fileUrl?: string | null
  fileName?: string | null
  fileSize?: string | number | null
  fileExtension?: string | null
  categoryId?: string | null
  categoryName?: string | null
  teamId?: string | null
  teamName?: string | null
  authorId?: string | null
  authorName?: string | null
  tags?: string | null
  status: number
  isPublic: boolean
  version?: number
  viewCount?: number
  likeCount?: number
  commentCount?: number
  favouriteCount?: number
  liked?: boolean
  favorited?: boolean
  wordCount?: number
  publishTime?: string | null
  createdAt?: string
  updatedAt?: string
  remark?: string | null
  /** 后端计算的正文可读标记（adminView 全库治理视角下他人私有文档为 false） */
  contentReadable?: boolean
}

export interface TransferDocumentResult {
  id: string
  title: string
  previousAuthorId: string | null
  authorId: string | null
  authorName: string
  status: number
}

export interface SearchHit {
  id: string
  title: string
  summary?: string | null
  snippet?: string | null
  categoryId?: string | null
  tags?: string[] | string | null
  authorId?: string | null
  status?: number | null
  publishTime?: string | null
  score: number
  highlight?: {
    title?: string[]
    summary?: string[]
    content?: string[]
  } | null
  teamId?: string | null
  isPublic?: boolean | null
  viewCount?: number
  likeCount?: number
  commentCount?: number
}

export interface DocumentSearchRequest {
  query?: string
  page?: number
  pageSize?: number
  categoryId?: string
  authorId?: string
  teamId?: string
  status?: number
}

export interface DocumentSearchResult {
  total: number
  page: number
  pageSize: number
  hits: SearchHit[]
}

export type SearchMode = 'hybrid' | 'vector' | 'keyword'

export interface ChunkHit {
  chunkId: string
  documentId: string
  documentTitle: string
  content: string
  heading: string | null
  score: number
  scores?: {
    vector: number | null
    keyword: number | null
  }
  bm25Score?: number
  vectorScore?: number
}

export interface ChatSource {
  index: number
  documentId: string
  documentTitle: string
  heading: string | null
  excerpt: string
  score: number
  chunkId?: string
  chunkIndex?: number
  totalChunks?: number
}

export interface DocumentChunkItem {
  chunkId: string
  chunkIndex: number
  totalChunks: number
  heading: string | null
  content: string
  charLength: number
  indexedAt: string | null
}

export interface DocumentChunksResponse {
  documentId: string
  documentStatus: number
  indexed: boolean
  totalChunks: number
  indexedAt: string | null
  items: DocumentChunkItem[]
}

export interface ChatResult {
  /** 本轮问答落库的会话 ID（服务端自动新建或续用），供续聊与历史回看 */
  sessionId: string | null
  answer: string
  sources: ChatSource[]
}

/** AI 对话会话（kh_ai_session） */
export interface ChatSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
}

/** 长期记忆条目（Mem0 抽取事实，feat-v22 治理接口返回） */
export interface MemoryItem {
  id: string
  memory: string
  layer: 'user' | 'session'
  createdAt: string | null
  updatedAt: string | null
}

/** AI 会话消息（kh_ai_message，assistant 消息带引用溯源） */
export interface ChatMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  sources?: ChatSource[] | null
  createdAt: string
}

export interface GraphHit {
  id: string
  name: string
  label?: string | null
  type?: string | null
  title?: string | null
  description?: string | null
  heading?: string | null
  documentId?: string | null
  summary?: string | null
  snippet?: string | null
}

export type GraphViewScope = 'all' | 'public' | 'team' | 'mine'

export interface GraphViewNode {
  id: string
  name: string
  kind: 'document' | 'entity' | 'tag'
  type?: string | null
  documentId?: string | null
  updatedAt?: string | null
  description?: string | null
  aliases?: string[]
  mentions?: number
  docCount?: number
  relDegree?: number
}

export interface GraphViewEdge {
  source: string
  target: string
  relation: string
  kind: 'mentions' | 'related' | 'tagged'
  weight?: number
}

export interface GraphDocumentSummary {
  id: string
  title: string
  summary: string | null
  categoryId: string | null
  tags: string[]
  isPublic: boolean
  teamId: string | null
  authorId: string | null
  updatedAt: string | null
  entityCount: number
  chunkCount: number
}

export interface GraphOverview {
  neo4jAvailable: boolean
  scope: GraphViewScope
  includeDocuments: boolean
  focusedDocument: GraphDocumentSummary | null
  documents: GraphDocumentSummary[]
  nodes: GraphViewNode[]
  edges: GraphViewEdge[]
  stats: {
    nodeCount: number
    edgeCount: number
    documentCount: number
    entityCount: number
    tagCount: number
    mentionCount: number
    relatedCount: number
    entityTypes: Array<{ type: string; count: number }>
  }
  topEntities: Array<{
    name: string
    type: string | null
    degree: number
    docCount?: number
    relDegree?: number
    mentions?: number
  }>
  recentNodes: Array<{ id: string; name: string; kind: string; updatedAt: string | null }>
  entityTypes: string[]
}

export interface GraphNeighborItem {
  entity: {
    name: string
    type: string
    description: string | null
    mentions: number
  }
  relation: string
  weight: number
  sourceChunkIds: string[]
  direction: 'out' | 'in'
}

export interface GraphEntitySourceChunk {
  chunkId: string
  heading: string | null
  content: string
  chunkIndex: number
}

export interface GraphEntitySourceDoc {
  documentId: string
  title: string
  summary: string | null
  categoryId: string | null
  updatedAt: string | null
  isPublic: boolean
  chunks: GraphEntitySourceChunk[]
}

export interface GraphEntityDetail {
  neo4jAvailable: boolean
  entity: {
    name: string
    type: string
    description: string | null
    aliases: string[]
    mentions: number
    docCount: number
  } | null
  relations: GraphNeighborItem[]
  sources: GraphEntitySourceDoc[]
}

export interface GraphSubgraph {
  neo4jAvailable: boolean
  center: string
  hops: number
  nodes: GraphViewNode[]
  edges: GraphViewEdge[]
}

export interface GraphCoverage {
  neo4jAvailable: boolean
  scope: GraphViewScope
  publishedCount: number
  indexedCount: number
  missingCount: number
  coverageRate: number
  orphanCount: number | null
}

export interface GraphOrphanSyncResult {
  scannedNeo4jDocs: number
  removedDocIds: string[]
  removedDocuments: number
  removedOrphanChunks: number
  removedOrphanEntities: number
}

export interface KgBuildEnqueueResult {
  taskId: string
  queued: number | 'all'
}

export interface TaskStatusView {
  taskId: string
  queue: string
  type: string | null
  documentIds: string[] | null
  state: string
  attemptsMade: number
  maxAttempts: number | null
  failedReason: string | null
  result: unknown
  enqueuedAt: number | null
  startedAt: number | null
  finishedAt: number | null
}

export interface GraphNode {
  id: string
  name: string
  type?: string | null
  description?: string | null
}

export interface GraphEdge {
  source: string
  target: string
  relation: string
  weight: number
  sourceChunkIds?: string[]
}

export interface UserVO {
  id: string
  username: string
  email?: string | null
  realName?: string | null
  avatar?: string | null
  status: number
  lastLoginAt?: string | null
  createdAt: string
  updatedAt: string
  roleCodes: string[]
}

export interface RoleItem {
  id: string
  roleName: string
  roleCode: string
  description?: string | null
  status?: number
}

export interface TeamItem {
  id: string
  teamName: string
  teamCode?: string | null
  description?: string | null
  leaderId?: string | null
  parentId?: string
  sort?: number
  status?: number
  memberCount?: number
}

export interface TeamTreeNode extends TeamItem {
  children?: TeamTreeNode[]
}

export interface ReviewTask {
  id: string
  documentId: string
  documentTitle?: string | null
  authorId?: string | null
  authorName?: string | null
  categoryName?: string | null
  teamId?: string | null
  teamName?: string | null
  documentStatus?: number | null
  documentDeleted?: boolean
  unassigned?: boolean
  isSelfAuthored?: boolean
  reviewerId?: string | null
  reviewerName?: string | null
  reviewResult?: number | null
  reviewComment?: string | null
  beforeStatus: number
  reviewedAt?: string | null
  createdAt: string
}

/** 审核范围规则（1 = 团队，2 = 文档分类） */
export interface ReviewScopeItem {
  id?: string
  scopeType: 1 | 2
  scopeId: string
  scopeName?: string | null
  includeChildren: boolean
}

export interface UserReviewScopesResult {
  userId: string
  items: ReviewScopeItem[]
}

export interface RagReindexResult {
  taskId: string
  queued: number
}

export interface IndexOutboxStats {
  pending?: number
  retry?: number
  succeeded?: number
  dead?: number
  [key: string]: number | undefined
}

export interface VisibilityPatrolResult {
  scanned: number
  synced: number
  failed: number
}

export interface UserStats {
  documentCount: number
  viewCount: number
  likeCount: number
  commentCount: number
}

/** 概览统计（首页统计卡；管理员为全库运营统计 all，其余为本人可见范围 visible） */
export interface DocumentOverviewStats {
  documentCount: number
  viewCount: number
  likeCount: number
  commentCount: number
  scope?: 'all' | 'visible'
}

/** 文档分类占比（首页环形图），categoryId 为 null 表示未分类 */
export interface CategoryStatItem {
  categoryId: string | null
  categoryName: string
  count: number
}

/** 访问趋势单日数据（缺失日期由后端补 0） */
export interface ViewTrendPoint {
  date: string
  count: number
}

/** 审计日志（首页「近期操作记录」与管理员「审计日志」共用） */
export interface AuditLogItem {
  id: string
  actorId: string
  actorName: string
  action: string
  targetType: string
  targetId: string | null
  targetName: string | null
  detail: string | null
  ip: string | null
  userAgent: string | null
  createdAt: string
  /** 相关文档当前是否仍存在（false 时前端渲染为「已删除」不可点） */
  targetExists: boolean
}

export interface AuditLogFilterQuery {
  action?: string
  actorId?: string
  targetId?: string
  ip?: string
  from?: string
  to?: string
}

export interface AuditLogPageQuery extends AuditLogFilterQuery {
  page?: number
  pageSize?: number
}

export interface AuditLogPageResult {
  items: AuditLogItem[]
  total: number
  page: number
  pageSize: number
}

export interface CategoryNode {
  id: string
  name: string
  parentId: string
  sort: number
  description?: string | null
  children?: CategoryNode[]
}

export interface CommentItem {
  id: string
  documentId: string
  userId: string
  userName: string
  content: string
  parentId?: string | null
  createdAt: string
}

export interface ShareLink {
  id: string
  documentId: string
  code: string
  needPassword: boolean
  expireAt?: string | null
  createdAt: string
  expired: boolean
}

export interface SharePreview {
  code: string
  title: string | null
  needPassword: boolean
  expireAt?: string | null
}

export interface ShareDocument {
  title: string
  summary?: string | null
  content: string
  expireAt?: string | null
}

export interface DocumentVersionSummary {
  id: string
  documentId: string
  version: number
  title: string
  summary?: string | null
  createBy?: string | null
  createdAt: string
}

export interface DocumentVersionDetail extends DocumentVersionSummary {
  content: string
}

export interface NotificationItem {
  id: string
  userId: string
  type: 'like' | 'comment' | 'system' | string
  title: string
  content?: string | null
  documentId?: string | null
  senderId?: string | null
  senderName?: string | null
  isRead: boolean
  createdAt: string
}

export interface PermissionNode {
  id: string
  parentId: string
  permissionName: string
  permissionCode: string
  permissionType: number
  children?: PermissionNode[]
}
