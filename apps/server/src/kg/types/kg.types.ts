/**
 * 知识图谱（KG）共用类型与数据契约
 */

/** 图谱实体（如「财务部」「入职流程」「知识库」） */
export interface ExtractedEntity {
  name: string;
  /** PERSON / ORGANIZATION / CONCEPT / DOCUMENT / PROCESS / PRODUCT … 见 constants/kg-schema.ts */
  type: string;
  description?: string;
  aliases?: string[];
}

/** 实体间关系：source -[relation]-> target */
export interface ExtractedRelation {
  source: string;
  target: string;
  relation: string;
  /** 置信度 0~1 */
  weight?: number;
}

/** 单个 chunk 的抽取结果 */
export interface ExtractionResult {
  chunkId?: string;
  entities: ExtractedEntity[];
  relations: ExtractedRelation[];
}

/** 单篇文档建图结果 */
export interface KgBuildResult {
  documentId: string;
  /** 参与建图的块数（受 KG_MAX_CHUNKS 上限约束） */
  chunks: number;
  /** 写入 / 复用的实体数 */
  entities: number;
  /** 写入 / 复用的关系数 */
  relations: number;
  /** 因抽取失败被跳过的块数 */
  failedChunks: number;
  /** 因低信息量被跳过 LLM 抽取的块数 */
  skippedChunks?: number;
  /** 是否因空正文或低信息量跳过整篇实体抽取 */
  skipped?: boolean;
  /** 跳过原因 */
  skipReason?: 'empty_content' | 'low_information';
  /** 是否存在未达重试阈值的部分分块失败 */
  partial?: boolean;
}

/** 批量建图汇总 */
export interface KgBuildSummary {
  succeeded: KgBuildResult[];
  failed: Array<{ documentId: string; message: string }>;
}

/** 图查询返回的实体 */
export interface GraphEntity {
  name: string;
  type: string;
  description: string | null;
  /** 提及该实体的文档块数 */
  mentions: number;
}

/** 图谱查询返回的邻居（实体 + 关系 + 关联实体） */
export interface GraphNeighbor {
  entity: GraphEntity;
  relation: string;
  weight: number;
  /** 关系来源块；严格可见性按这些块所属文档判定 */
  sourceChunkIds: string[];
  /** 关系方向：out = 本实体指向邻居，in = 邻居指向本实体 */
  direction: 'out' | 'in';
}

/**
 * 图谱关键词检索命中（feat-v10）
 *
 * 跨三类节点（KnowledgeDocument / DocumentChunk / KnowledgeEntity），
 * 关键词在节点的 name / title / summary / heading / description / content
 * 六种属性上做大小写不敏感的包含匹配。
 */
export interface GraphSearchHit {
  /** 节点业务 ID：文档 id / 实体 name（同为唯一键） */
  id: string;
  /** 展示名：实体名 / 文档标题 / 块 heading */
  name: string;
  /** 节点标签：KnowledgeDocument | DocumentChunk | KnowledgeEntity */
  label: string;
  /** 实体类型（仅实体节点有值） */
  type: string | null;
  /** 文档标题（文档节点自身 / 块所属文档） */
  title: string | null;
  description: string | null;
  heading: string | null;
  documentId: string | null;
  summary: string | null;
  /** 命中上下文片段：content 前 160 字（不回传全文） */
  snippet: string | null;
}

/**
 * 对话 RAG 的图谱命中（Agent retrieve_graph 工具 / 非流式问答）。
 *
 * 与 GraphSearchHit 的区别：这里不是跨节点全文搜索，而是
 * 「短实体名 → 实体 → 实体间关系 → 来源文档」这一条对话检索链。
 * 图谱只提供关系线索，不能当制度原文，因此不返回 chunk 正文。
 */
export interface GraphChatHit {
  /** 归一化后的检索词，多个用 ` / ` 拼接 */
  query: string;
  entities: Array<{
    name: string;
    type: string | null;
    description: string | null;
  }>;
  relations: Array<{
    source: string;
    relation: string;
    target: string;
    /** 关系来源块；用于严格权限过滤与溯源 */
    sourceChunkIds?: string[];
  }>;
  documents: Array<{
    documentId: string;
    title: string;
  }>;
  /**
   * Neo4j 已连接但查询失败时的原因。
   * 未启用 / 未连接不写 error，按「没有匹配实体」处理。
   */
  error?: string;
}

/** 图谱可视化：实体节点（GET /kg/nodes） */
export interface GraphNode {
  id: string;
  name: string;
  type: string;
  description: string | null;
}

/** 图谱可视化：实体间 RELATED_TO 边（GET /kg/edges） */
export interface GraphEdge {
  source: string;
  target: string;
  /** 关系语义（边类型恒为 RELATED_TO，语义在属性上） */
  relation: string;
  weight: number;
  /** 关系来源块；无来源的存量边仅管理员可读 */
  sourceChunkIds: string[];
}

/** 图谱视图切片（始终在当前用户 retrieve 权限边界内生效） */
export type GraphViewScope = 'all' | 'public' | 'team' | 'mine';

/** 全景图谱可视化节点 */
export interface GraphViewNode {
  id: string;
  name: string;
  kind: 'document' | 'entity' | 'tag';
  type?: string | null;
  documentId?: string | null;
  updatedAt?: string | null;
  description?: string | null;
  aliases?: string[];
  mentions?: number;
  docCount?: number;
  relDegree?: number;
}

/** 全景图谱可视化边 */
export interface GraphViewEdge {
  source: string;
  target: string;
  relation: string;
  kind: 'mentions' | 'related' | 'tagged';
  weight?: number;
}

/** 图谱内已入图文档摘要（供左侧文档导航栏与单篇下钻使用） */
export interface GraphDocumentSummary {
  id: string;
  title: string;
  summary: string | null;
  categoryId: string | null;
  tags: string[];
  isPublic: boolean;
  teamId: string | null;
  authorId: string | null;
  updatedAt: string | null;
  entityCount: number;
  chunkCount: number;
}

/** 全景图谱数据包（GET /kg/overview） */
export interface GraphOverview {
  /** Neo4j 当前是否可用；false 时前端展示降级提示而非正常空态 */
  neo4jAvailable: boolean;
  /** 当前生效的数据范围切片 */
  scope: GraphViewScope;
  /** 当前画布是否包含文档节点图层 */
  includeDocuments: boolean;
  /** 单篇聚焦模式下的当前文档摘要 */
  focusedDocument: GraphDocumentSummary | null;
  /** 当前范围切片下的已入图文档列表（供左侧导航栏展示） */
  documents: GraphDocumentSummary[];
  nodes: GraphViewNode[];
  edges: GraphViewEdge[];
  stats: {
    nodeCount: number;
    edgeCount: number;
    documentCount: number;
    entityCount: number;
    tagCount: number;
    mentionCount: number;
    relatedCount: number;
    entityTypes: Array<{ type: string; count: number }>;
  };
  topEntities: Array<{
    name: string;
    type: string | null;
    degree: number;
    docCount?: number;
    relDegree?: number;
    mentions?: number;
  }>;
  recentNodes: Array<{
    id: string;
    name: string;
    kind: string;
    updatedAt: string | null;
  }>;
  entityTypes: string[];
}

/** 实体原文溯源：单个命中分块 */
export interface GraphEntitySourceChunk {
  chunkId: string;
  heading: string | null;
  content: string;
  chunkIndex: number;
}

/** 实体原文溯源：按文档聚合的来源列表 */
export interface GraphEntitySourceDoc {
  documentId: string;
  title: string;
  summary: string | null;
  categoryId: string | null;
  updatedAt: string | null;
  isPublic: boolean;
  chunks: GraphEntitySourceChunk[];
}

/** 实体详情与原文溯源响应（GET /kg/entity-detail） */
export interface GraphEntityDetail {
  neo4jAvailable: boolean;
  entity: {
    name: string;
    type: string;
    description: string | null;
    aliases: string[];
    mentions: number;
    docCount: number;
  } | null;
  relations: GraphNeighbor[];
  sources: GraphEntitySourceDoc[];
}

/** 实体 1~2 跳邻居子图响应（GET /kg/subgraph） */
export interface GraphSubgraph {
  neo4jAvailable: boolean;
  center: string;
  hops: number;
  nodes: GraphViewNode[];
  edges: GraphViewEdge[];
}

/** 当前权限与视图范围的入图覆盖率（GET /kg/coverage） */
export interface GraphCoverage {
  neo4jAvailable: boolean;
  scope: GraphViewScope;
  publishedCount: number;
  indexedCount: number;
  missingCount: number;
  coverageRate: number;
  /** 仅管理员可见：Neo4j 中残留的孤儿文档节点数 */
  orphanCount: number | null;
}

/** 管理员孤儿节点清理结果（POST /kg/sync-orphans） */
export interface GraphOrphanSyncResult {
  scannedNeo4jDocs: number;
  removedDocIds: string[];
  removedDocuments: number;
  removedOrphanChunks: number;
  removedOrphanEntities: number;
}

