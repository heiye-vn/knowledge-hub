import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import neo4j, { Driver, Session } from 'neo4j-driver';
import { EntityManager } from 'typeorm';
import {
  DocumentEntity,
  DocumentStatus,
} from '../document/entities/document.entity.js';
import { ChunkingService } from '../rag/chunking.service.js';
import { ExtractionService } from './extraction.service.js';
import type {
  ExtractionOutcome,
} from './extraction.service.js';
import type {
  GraphChatHit,
  GraphCoverage,
  GraphDocumentSummary,
  GraphEdge,
  GraphEntity,
  GraphEntityDetail,
  GraphEntitySourceDoc,
  GraphNeighbor,
  GraphNode,
  GraphOrphanSyncResult,
  GraphOverview,
  GraphSearchHit,
  GraphSubgraph,
  GraphViewEdge,
  GraphViewNode,
  GraphViewScope,
  KgBuildResult,
} from './types/kg.types.js';
import { splitGraphKeywords } from './chat-graph.js';
import {
  DEFAULT_KG_MIN_CHUNK_EFFECTIVE_CHARS,
  DEFAULT_KG_MIN_EFFECTIVE_CHARS,
  evaluateKgContent,
} from './kg-content-filter.js';
import type { PipelineDocument } from '../rag/types/rag.types.js';
import type { DocumentAccessScope } from '../document/document-access.js';
import {
  neo4jAccessParams,
  neo4jDocumentAccessWhere,
  neo4jRelationAccessWhere,
} from '../document/document-access.js';

/** 单篇建图最多参与的块数：按实测单块 19~57s，30 块 ≈ 10~30 分钟（并发 3 后 ≈ 4~10 分钟） */
const DEFAULT_MAX_CHUNKS = 30;
/** 默认单篇分块抽取失败率上限：达到或超过该比例即判定建图失败并重试，防止静默产出残缺图谱 */
const DEFAULT_MAX_CHUNK_FAILURE_RATIO = 0.5;

/** 图谱全景空骨架：Neo4j 不可用 / 查询异常时降级返回，前端依据 neo4jAvailable 区分降级与正常空态 */
function emptyOverview(options?: {
  neo4jAvailable?: boolean;
  scope?: GraphViewScope;
  includeDocuments?: boolean;
}): GraphOverview {
  return {
    neo4jAvailable: options?.neo4jAvailable ?? false,
    scope: options?.scope ?? 'all',
    includeDocuments: options?.includeDocuments ?? false,
    focusedDocument: null,
    documents: [],
    nodes: [],
    edges: [],
    stats: {
      nodeCount: 0,
      edgeCount: 0,
      documentCount: 0,
      entityCount: 0,
      tagCount: 0,
      mentionCount: 0,
      relatedCount: 0,
      entityTypes: [],
    },
    topEntities: [],
    recentNodes: [],
    entityTypes: [],
  };
}

/** 视图切片 Cypher 条件（必须叠加在 neo4jDocumentAccessWhere 权限边界之内） */
function neo4jGraphSliceWhere(
  alias = 'd',
  options?: { includeDocumentId?: boolean; includeDateRange?: boolean },
): string {
  const parts = [
    `($viewScope = 'all' ` +
      `OR ($viewScope = 'public' AND ${alias}.isPublic = true) ` +
      `OR ($viewScope = 'team' AND ${alias}.teamId IS NOT NULL AND ${alias}.teamId IN $accessTeamIds) ` +
      `OR ($viewScope = 'mine' AND ${alias}.authorId = $accessUserId))`,
    `($categoryId IS NULL OR ${alias}.categoryId = $categoryId)`,
  ];
  if (options?.includeDocumentId !== false) {
    parts.push(`($documentId IS NULL OR ${alias}.id = $documentId)`);
  }
  if (options?.includeDateRange) {
    parts.push(`($from IS NULL OR toString(${alias}.updatedAt) >= $from)`);
    parts.push(`($to IS NULL OR toString(${alias}.updatedAt) <= $to)`);
  }
  return `(${parts.join(' AND ')})`;
}

/** 可见性 + 视图切片组合文档过滤条件 */
function neo4jVisibleSlicedDocWhere(
  alias = 'd',
  options?: { includeDocumentId?: boolean; includeDateRange?: boolean },
): string {
  return `(${neo4jDocumentAccessWhere(alias)} AND ${neo4jGraphSliceWhere(alias, options)})`;
}

/** 可见性 + 视图切片组合关系过滤条件（严格按 sourceChunkIds 回溯来源文档） */
function neo4jSlicedRelationWhere(
  relationAlias = 'r',
  options?: { includeDocumentId?: boolean; includeDateRange?: boolean },
): string {
  return (
    `EXISTS { ` +
    `MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(c:DocumentChunk) ` +
    `WHERE c.chunkId IN coalesce(${relationAlias}.sourceChunkIds, []) ` +
    `AND ${neo4jVisibleSlicedDocWhere('d', options)} ` +
    `}`
  );
}

function splitTags(raw: unknown): string[] {
  if (!raw) return [];
  const str =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw)
        ? raw.map((item) => String(item ?? '')).join(',')
        : '';
  return str
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * KG 知识图谱构建（Neo4j）
 *
 * 图模型：
 * ```
 * (KnowledgeDocument)-[:HAS_CHUNK]->(DocumentChunk)-[:MENTIONS]->(KnowledgeEntity)
 * (KnowledgeEntity)-[:RELATED_TO {relation, weight, sourceChunkIds}]->(KnowledgeEntity)
 * ```
 * ⚠️ 实体间**边类型恒为 RELATED_TO**，语义在 `relation` 属性上。
 *
 * 【核心性能与可靠性设计】
 * - **启动即建唯一约束**：`KnowledgeEntity.name` / `DocumentChunk.chunkId` /
 *   `KnowledgeDocument.id` 建立唯一索引约束，防止 MERGE 退化为全表扫描。
 * - **批量并发抽取（`extractBatch`）**：支持多块并行 LLM 抽取，大幅提升抽取吞吐。
 * - **块数上限 `KG_MAX_CHUNKS`**：超长文档按序截断，防止单篇耗时不可控。
 * - **写图使用 UNWIND 批量写入**：一条 Cypher 提交整个批次，消除频繁往返开销。
 * - **全部块抽取失败视为整篇失败并抛错**：触发异步队列重试，防止生成残缺知识图谱。
 *
 * 降级：Neo4j 不可用时跳过写入（不抛错阻断发布）。
 */
@Injectable()
export class GraphBuildService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GraphBuildService.name);
  private driver: Driver | null = null;
  private readonly enabled: boolean;
  private readonly maxChunks: number;
  private readonly minEffectiveChars: number;
  private readonly minChunkEffectiveChars: number;
  private readonly maxChunkFailureRatio: number;
  /** 约束只需建一次；并发调用复用同一次初始化 */
  private constraintsReady: Promise<void> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly chunkingService: ChunkingService,
    private readonly extractionService: ExtractionService,
    @Optional()
    @InjectEntityManager()
    private readonly em?: EntityManager,
  ) {
    this.enabled = this.config.get<string>('NEO4J_ENABLED', 'true') !== 'false';
    this.maxChunks = Math.max(
      1,
      Number(config.get('KG_MAX_CHUNKS', DEFAULT_MAX_CHUNKS)),
    );
    this.minEffectiveChars = readNonNegativeInt(
      config.get('KG_MIN_EFFECTIVE_CHARS'),
      DEFAULT_KG_MIN_EFFECTIVE_CHARS,
    );
    this.minChunkEffectiveChars = readNonNegativeInt(
      config.get('KG_MIN_CHUNK_EFFECTIVE_CHARS'),
      DEFAULT_KG_MIN_CHUNK_EFFECTIVE_CHARS,
    );
    this.maxChunkFailureRatio = readFailureRatio(
      config.get('KG_MAX_CHUNK_FAILURE_RATIO'),
      DEFAULT_MAX_CHUNK_FAILURE_RATIO,
    );
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) {
      this.logger.warn('Neo4j 已禁用（NEO4J_ENABLED=false），KG 功能不可用');
      return;
    }
    const uri = this.config.get('NEO4J_URI', 'bolt://localhost:7587');
    const user = this.config.get('NEO4J_USER', 'neo4j');
    const password = this.config.get('NEO4J_PASSWORD', '');

    this.driver = neo4j.driver(uri, neo4j.auth.basic(user, password));
    try {
      await this.driver.verifyConnectivity();
      this.logger.log(`Neo4j 已连接：${uri}`);
      void this.ensureConstraints().catch((err) => {
        this.logger.warn(
          `Neo4j 约束创建失败（首次建图时重试）：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Neo4j 不可用，KG 写入将跳过：${message}`);
      await this.driver.close().catch(() => undefined);
      this.driver = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.driver?.close();
  }

  /** 配置层面是否启用（与连接是否可用区分，供健康检查与巡检标记 disabled） */
  isEnabled(): boolean {
    return this.enabled;
  }

  isAvailable(): boolean {
    return this.driver !== null;
  }

  /** 主动探活：重新校验 Bolt 连接；失败由健康检查统一降级 */
  async ping(): Promise<void> {
    if (!this.driver) {
      throw new Error('Neo4j 未启用或连接不可用');
    }
    await this.driver.verifyConnectivity();
  }

  /**
   * 为单篇文档全量重建图谱（先抽后写，幂等）。
   * - 空正文：清理旧图谱后跳过，防止残留脏节点；
   * - 低信息量正文：清理旧图谱后仅保留 KnowledgeDocument 节点，跳过 LLM 抽取；
   * - 正常正文：先完成分块与批量抽取并校验失败率，达到阈值直接抛错并保留原有图谱。
   */
  async buildForDocument(doc: PipelineDocument): Promise<KgBuildResult> {
    if (!this.isAvailable()) {
      throw new Error('Neo4j 不可用（NEO4J_ENABLED / NEO4J_URI）');
    }

    const docEval = evaluateKgContent(doc.content, this.minEffectiveChars);
    if (docEval.reason === 'empty_content') {
      await this.deleteForDocument(doc.id);
      this.logger.log(`文档内容为空，已清理旧图谱并跳过 KG：documentId=${doc.id}`);
      return {
        documentId: doc.id,
        chunks: 0,
        entities: 0,
        relations: 0,
        failedChunks: 0,
        skipped: true,
        skipReason: 'empty_content',
      };
    }

    if (docEval.reason === 'low_information') {
      await this.deleteForDocument(doc.id);
      await this.ensureConstraints();
      const session = this.driver!.session();
      try {
        await this.upsertDocumentNode(session, doc);
      } finally {
        await session.close();
      }
      this.logger.log(
        `文档有效正文不足，跳过实体抽取仅保留文档节点：documentId=${doc.id}, ` +
          `effectiveChars=${docEval.effectiveChars}/${docEval.minEffectiveChars}`,
      );
      return {
        documentId: doc.id,
        chunks: 0,
        entities: 0,
        relations: 0,
        failedChunks: 0,
        skipped: true,
        skipReason: 'low_information',
      };
    }

    // ① 先在 Neo4j 写入之外完成分块与抽取：若分块异常或 LLM 大面积失败，不误删旧图谱
    const allChunks = await this.chunkingService.chunk({
      content: doc.content,
      documentId: doc.id,
      documentTitle: doc.title,
      categoryId: doc.categoryId,
      authorId: doc.authorId,
      teamId: doc.teamId,
      isPublic: doc.isPublic,
      docStatus: doc.status,
      publishTime: toIso(doc.publishTime),
    });
    const chunks = allChunks.slice(0, this.maxChunks);
    if (allChunks.length > chunks.length) {
      this.logger.warn(
        `文档块数超上限，KG 仅处理前 ${chunks.length}/${allChunks.length} 块：documentId=${doc.id}`,
      );
    }

    const extractableChunks = chunks.filter(
      (c) => evaluateKgContent(c.content, this.minChunkEffectiveChars).eligible,
    );
    const skippedChunks = chunks.length - extractableChunks.length;
    if (skippedChunks > 0) {
      this.logger.log(
        `跳过低信息量分块实体抽取：documentId=${doc.id}, skipped=${skippedChunks}/${chunks.length}`,
      );
    }

    // ② 批量抽取（并发受 KG_EXTRACT_CONCURRENCY 控制）
    const outcomes = extractableChunks.length
      ? await this.extractionService.extractBatch(
          extractableChunks.map((c) => ({
            chunkId: c.chunkId,
            content: c.content,
            heading: c.heading ?? null,
          })),
          doc.title,
        )
      : [];
    const failedChunks = outcomes.filter((o) => o.error).length;
    for (const o of outcomes) {
      if (o.error) {
        this.logger.warn(
          `KG 抽取失败，跳过该块：documentId=${doc.id}, chunkId=${o.chunkId}, ${o.error}`,
        );
      }
    }

    // 失败率达阈值 → 视为整篇失败，抛错让队列重试且保留 Neo4j 既有图谱
    if (
      extractableChunks.length > 0 &&
      failedChunks > 0 &&
      failedChunks / extractableChunks.length >= this.maxChunkFailureRatio
    ) {
      throw new Error(
        `KG 抽取失败率超阈值（已保留原有图谱）：documentId=${doc.id}, ` +
          `failedChunks=${failedChunks}/${extractableChunks.length}, threshold=${this.maxChunkFailureRatio}`,
      );
    }

    // ③ 抽取通过门槛后，再清旧建新（幂等）
    await this.deleteForDocument(doc.id);
    await this.ensureConstraints();

    const session = this.driver!.session();
    try {
      await this.upsertDocumentNode(session, doc);

      // ④ 块节点 + HAS_CHUNK 边
      if (chunks.length > 0) {
        await session.run(
          `UNWIND $chunks AS c
           MERGE (k:DocumentChunk {chunkId: c.chunkId})
           SET k.documentId = c.documentId, k.content = c.content, k.heading = c.heading,
               k.chunkIndex = c.chunkIndex, k.totalChunks = c.totalChunks,
               k.updatedAt = datetime()
           WITH k, c
           MATCH (d:KnowledgeDocument {id: c.documentId})
           MERGE (d)-[r:HAS_CHUNK]->(k)
           SET r.chunkIndex = c.chunkIndex`,
          {
            chunks: chunks.map((c) => ({
              chunkId: c.chunkId,
              documentId: doc.id,
              content: c.content,
              heading: c.heading ?? null,
              chunkIndex: c.chunkIndex,
              totalChunks: c.totalChunks,
            })),
          },
        );
      }

      // ⑤ 实体 / MENTIONS / RELATED_TO（合并抽取结果后批量写）
      const entityMap = new Map<string, ExtractionOutcome['result']['entities'][number]>();
      const mentions: Array<{ chunkId: string; name: string }> = [];
      const relations = new Map<
        string,
        {
          source: string;
          target: string;
          relation: string;
          weight: number;
          sourceChunkIds: Set<string>;
        }
      >();

      for (const o of outcomes) {
        for (const e of o.result.entities) {
          // 同名实体跨块合并：description 取先出现的非空值
          const existing = entityMap.get(e.name);
          if (existing) {
            if (!existing.description && e.description) existing.description = e.description;
          } else {
            entityMap.set(e.name, e);
          }
          mentions.push({ chunkId: o.chunkId, name: e.name });
        }
        for (const r of o.result.relations) {
          // 图存储每对实体只有一条 RELATED_TO，同对多语义时保留权重最高的一条；
          // 来源块必须与最终保留的 relation 语义一致，避免权限过滤串语义。
          const weight = r.weight ?? 0.5;
          const key = `${r.source}|${r.target}`;
          const existing = relations.get(key);
          if (!existing) {
            relations.set(key, {
              source: r.source,
              target: r.target,
              relation: r.relation,
              weight,
              sourceChunkIds: new Set([o.chunkId]),
            });
          } else if (weight > existing.weight) {
            existing.relation = r.relation;
            existing.weight = weight;
            existing.sourceChunkIds = new Set([o.chunkId]);
          } else if (existing.relation === r.relation) {
            existing.weight = Math.max(existing.weight, weight);
            existing.sourceChunkIds.add(o.chunkId);
          }
        }
      }

      await this.writeEntities(session, [...entityMap.values()]);
      await this.writeMentions(session, mentions);
      await this.writeRelations(
        session,
        [...relations.values()].map(({ sourceChunkIds, ...relation }) => ({
          ...relation,
          sourceChunkIds: [...sourceChunkIds],
        })),
      );

      const partial = failedChunks > 0;
      const result: KgBuildResult = {
        documentId: doc.id,
        chunks: chunks.length,
        entities: entityMap.size,
        relations: relations.size,
        failedChunks,
        skippedChunks,
        partial,
      };
      if (partial) {
        this.logger.warn(
          `KG 建图部分完成：documentId=${doc.id}, chunks=${chunks.length}, ` +
            `skippedChunks=${skippedChunks}, entities=${entityMap.size}, ` +
            `relations=${relations.size}, failedChunks=${failedChunks}`,
        );
      } else {
        this.logger.log(
          `KG 建图完成：documentId=${doc.id}, chunks=${chunks.length}, ` +
            `skippedChunks=${skippedChunks}, entities=${entityMap.size}, ` +
            `relations=${relations.size}, failedChunks=${failedChunks}`,
        );
      }
      return result;
    } finally {
      await session.close();
    }
  }

  /** 批量建图：单篇失败不影响其余，失败明细随汇总返回 */
  async buildBatch(docs: PipelineDocument[]): Promise<{
    succeeded: KgBuildResult[];
    failed: Array<{ documentId: string; message: string }>;
  }> {
    const succeeded: KgBuildResult[] = [];
    const failed: Array<{ documentId: string; message: string }> = [];
    for (const doc of docs) {
      try {
        succeeded.push(await this.buildForDocument(doc));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`KG 建图失败：documentId=${doc.id}, ${message}`);
        failed.push({ documentId: doc.id, message });
      }
    }
    return { succeeded, failed };
  }

  /**
   * 删除文档及其块，并清理「已无人提及」的孤儿实体，避免图膨胀。
   * 幂等：文档不存在时等价于空操作。
   */
  async deleteForDocument(documentId: string): Promise<void> {
    if (!this.isAvailable()) return;
    const session = this.driver!.session();
    try {
      // 先剔除关系边来源中属于本文件的块；来源被清空说明这条边不再有可见依据
      await session.run(
        `MATCH (d:KnowledgeDocument {id: $id})-[:HAS_CHUNK]->(c:DocumentChunk)
         WITH collect(c.chunkId) AS chunkIds
         MATCH ()-[r:RELATED_TO]->()
         WHERE any(cid IN coalesce(r.sourceChunkIds, []) WHERE cid IN chunkIds)
         SET r.sourceChunkIds = [
           cid IN coalesce(r.sourceChunkIds, []) WHERE NOT cid IN chunkIds
         ]
         WITH r WHERE size(r.sourceChunkIds) = 0
         DELETE r`,
        { id: documentId },
      );
      // DETACH DELETE 会先拆掉节点上的所有关系边再删节点
      await session.run(
        `MATCH (d:KnowledgeDocument {id: $id})
         OPTIONAL MATCH (d)-[:HAS_CHUNK]->(c:DocumentChunk)
         DETACH DELETE c, d`,
        { id: documentId },
      );
      // 孤儿实体：不再被任何块 MENTIONS 的实体整点删除（同时拆掉 RELATED_TO 残留边）
      await session.run(
        `MATCH (e:KnowledgeEntity)
         WHERE NOT (e)<-[:MENTIONS]-()
         DETACH DELETE e`,
      );
      this.logger.log(`KG 图谱已删除：documentId=${documentId}`);
    } finally {
      await session.close();
    }
  }

  /**
   * 原地更新知识图谱中文档节点的元数据（title / summary / categoryId / tags / 可见性）
   * 仅修改非正文元数据时调用，避免重新执行全篇 LLM 实体抽取。
   * @returns 是否命中已有文档节点（false 表示节点不存在，调用方可回退入队建图）
   */
  async updateDocumentMetadata(doc: {
    id: string;
    title: string;
    summary?: string | null;
    categoryId?: string | null;
    authorId?: string | null;
    teamId?: string | null;
    isPublic?: boolean;
    status: number;
    tags?: string | null;
  }): Promise<boolean> {
    if (!this.isAvailable()) return false;
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (d:KnowledgeDocument {id: $id})
         SET d.title = $title, d.summary = $summary, d.categoryId = $categoryId,
             d.authorId = $authorId, d.teamId = $teamId, d.isPublic = $isPublic,
             d.status = $status, d.tags = $tags, d.updatedAt = datetime()
         RETURN count(d) AS updated`,
        {
          id: doc.id,
          title: doc.title,
          summary: doc.summary ?? '',
          categoryId: doc.categoryId ?? null,
          authorId: doc.authorId ?? null,
          teamId: doc.teamId ?? null,
          isPublic: doc.isPublic ?? false,
          status: doc.status,
          tags: doc.tags ?? null,
        },
      );
      const updated = toNum(result.records[0]?.get('updated'));
      if (updated > 0) {
        this.logger.log(`KG 文档节点元数据已原地更新：documentId=${doc.id}`);
      }
      return updated > 0;
    } finally {
      await session.close();
    }
  }

  /**
   * 原地更新知识图谱中文档节点的可见性（isPublic, teamId, authorId）
   * 供文档更新或存量回填时调用，避免重新抽取图谱
   */
  async updateVisibility(
    documentId: string,
    vis: {
      isPublic: boolean;
      teamId?: string | null;
      authorId?: string | null;
    },
  ): Promise<void> {
    if (!this.isAvailable()) return;
    const session = this.driver!.session();
    try {
      await session.run(
        `MATCH (d:KnowledgeDocument {id: $id})
         SET d.isPublic = $isPublic, d.teamId = $teamId, d.authorId = $authorId, d.updatedAt = datetime()`,
        {
          id: documentId,
          isPublic: vis.isPublic,
          teamId: vis.teamId ?? null,
          authorId: vis.authorId ?? null,
        },
      );
      this.logger.log(
        `KG 文档节点可见性已更新：documentId=${documentId}, isPublic=${vis.isPublic}, teamId=${vis.teamId ?? '-'}`,
      );
    } finally {
      await session.close();
    }
  }

  /** 统计缺 isPublic 属性的图谱文档节点数量（存量缺口探测） */
  async countMissingVisibilityDocs(): Promise<number> {
    if (!this.isAvailable()) return 0;
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (d:KnowledgeDocument) WHERE d.isPublic IS NULL RETURN count(d) AS cnt`,
      );
      return toNum(result.records[0]?.get('cnt'));
    } catch {
      return 0;
    } finally {
      await session.close();
    }
  }

  /** 实体检索：按关键词（大小写不敏感的包含匹配）+ 提及次数排序 */
  async listEntities(keyword = '', limit = 20, scope?: DocumentAccessScope): Promise<GraphEntity[]> {
    if (!this.isAvailable()) return [];
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[m:MENTIONS]->(e:KnowledgeEntity)
         WHERE (${neo4jDocumentAccessWhere('d')})
           AND ($keyword = '' OR toLower(e.name) CONTAINS toLower($keyword))
         RETURN e.name AS name, e.type AS type, e.description AS description,
                count(m) AS mentions
         ORDER BY mentions DESC, name
         LIMIT $limit`,
        { keyword, limit: neo4j.int(limit), ...neo4jAccessParams(scope) },
      );
      return result.records.map((r) => ({
        name: r.get('name'),
        type: r.get('type') ?? 'CONCEPT',
        description: r.get('description') ?? null,
        mentions: toNum(r.get('mentions')),
      }));
    } finally {
      await session.close();
    }
  }

  /** 邻居查询：某实体的全部 RELATED_TO 关系（不分方向），按权重倒序 */
  async getNeighbors(name: string, limit = 20, scope?: DocumentAccessScope): Promise<GraphNeighbor[]> {
    if (!this.isAvailable()) return [];
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (a:KnowledgeEntity {name: $name})-[r:RELATED_TO]-(b:KnowledgeEntity)
         WHERE ${neo4jRelationAccessWhere('r')}
         RETURN b.name AS name, b.type AS type, b.description AS description,
                r.relation AS relation, r.weight AS weight,
                r.sourceChunkIds AS sourceChunkIds,
                (startNode(r) = a) AS outbound
         ORDER BY r.weight DESC
         LIMIT $limit`,
        { name, limit: neo4j.int(limit), ...neo4jAccessParams(scope) },
      );
      return result.records.map((r) => ({
        entity: {
          name: r.get('name'),
          type: r.get('type') ?? 'CONCEPT',
          description: r.get('description') ?? null,
          mentions: 0,
        },
        relation: r.get('relation') ?? 'RELATED_TO',
        weight: r.get('weight') ?? 0.5,
        sourceChunkIds: (r.get('sourceChunkIds') as string[] | null) ?? [],
        direction: r.get('outbound') ? 'out' : 'in',
      }));
    } finally {
      await session.close();
    }
  }

  /** 图规模统计（管理 / 排查用） */
  async getStats(scope?: DocumentAccessScope): Promise<{
    documents: number;
    chunks: number;
    entities: number;
    relations: number;
  }> {
    if (!this.isAvailable()) {
      return { documents: 0, chunks: 0, entities: 0, relations: 0 };
    }
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `OPTIONAL MATCH (d:KnowledgeDocument)
         WHERE ${neo4jDocumentAccessWhere('d')}
         WITH count(DISTINCT d) AS documents
         OPTIONAL MATCH (d2:KnowledgeDocument)-[:HAS_CHUNK]->(c:DocumentChunk)
         WHERE ${neo4jDocumentAccessWhere('d2')}
         WITH documents, count(DISTINCT c) AS chunks
         OPTIONAL MATCH (d3:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity)
         WHERE ${neo4jDocumentAccessWhere('d3')}
         WITH documents, chunks, count(DISTINCT e) AS entities
         OPTIONAL MATCH (a:KnowledgeEntity)-[r:RELATED_TO]->(b:KnowledgeEntity)
         WHERE ${neo4jRelationAccessWhere('r')}
         RETURN documents, chunks, entities, count(DISTINCT r) AS relations`,
        neo4jAccessParams(scope),
      );
      const record = result.records[0];
      return {
        documents: toNum(record?.get('documents')),
        chunks: toNum(record?.get('chunks')),
        entities: toNum(record?.get('entities')),
        relations: toNum(record?.get('relations')),
      };
    } finally {
      await session.close();
    }
  }

  /**
   * 图谱关键词检索（feat-v10）：跨三类节点全属性匹配。
   *
   * 与 `listEntities` 的区别：那只搜 KnowledgeEntity.name 一种属性；
   * 这里把关键词打到文档（title/summary）、块（heading/content）、
   * 实体（name/description）六种属性上，前端「图谱检索」页的
   * 主查询。`coalesce` 兜底缺属性，`toLower` 大小写不敏感包含匹配。
   */
  async searchGraph(keyword: string, limit = 50, scope?: DocumentAccessScope): Promise<GraphSearchHit[]> {
    if (!this.isAvailable()) return [];
    const kw = keyword.trim();
    if (!kw) return [];
    const cap = Math.min(Math.max(limit, 1), 200);
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (n)
         WHERE (toLower(coalesce(n.name, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(n.title, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(n.heading, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(n.description, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(n.summary, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(n.content, '')) CONTAINS toLower($kw))
           AND ($unrestricted OR (
             (n:KnowledgeDocument AND (${neo4jDocumentAccessWhere('n')}))
             OR (n:DocumentChunk AND EXISTS {
               MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(n)
               WHERE ${neo4jDocumentAccessWhere('d')}
             })
             OR (n:KnowledgeEntity AND EXISTS {
               MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(n)
               WHERE ${neo4jDocumentAccessWhere('d')}
             })
           ))
         RETURN labels(n)[0] AS label,
                coalesce(n.name, n.title, n.heading, n.id, n.chunkId) AS name,
                coalesce(n.id, n.chunkId, n.name) AS id,
                n.type AS type, n.title AS title, n.description AS description,
                n.heading AS heading, n.documentId AS documentId, n.summary AS summary,
                CASE WHEN n.content IS NULL THEN null
                     ELSE substring(n.content, 0, 160) END AS snippet
         ORDER BY label, name
         LIMIT $limit`,
        { kw, limit: neo4j.int(cap), ...neo4jAccessParams(scope) },
      );
      return result.records.map((r) => ({
        id: r.get('id'),
        name: r.get('name'),
        label: r.get('label'),
        type: r.get('type') ?? null,
        title: r.get('title') ?? null,
        description: r.get('description') ?? null,
        heading: r.get('heading') ?? null,
        documentId: r.get('documentId') ?? null,
        summary: r.get('summary') ?? null,
        snippet: r.get('snippet') ?? null,
      }));
    } finally {
      await session.close();
    }
  }

  /**
   * 对话 RAG：按短实体名找可见实体，再查这些实体之间的关系与来源文档。
   * 只做相等 / 前缀 / 后缀，避免「发票」CONTAINS 命中整篇制度标题。
   * 关系、文档用同一 session 顺序查，避免并发共用 session 丢边。
   */
  async retrieveForChat(
    keyword: string | string[],
    limit = 8,
    scope?: DocumentAccessScope,
  ): Promise<GraphChatHit> {
    const kws = splitGraphKeywords(keyword);
    const empty: GraphChatHit = {
      query: kws.join(' / '),
      entities: [],
      relations: [],
      documents: [],
    };
    if (!this.isAvailable()) {
      this.logger.warn('跳过图谱对话检索（Neo4j 不可用）');
      return empty;
    }
    if (!kws.length) return empty;

    const cap = Math.min(Math.max(limit, 1), 20);
    const vis = neo4jAccessParams(scope);
    const session = this.driver!.session();
    try {
      // 先找实体：短词对 name/aliases 做相等、前缀、后缀（不用 CONTAINS，避免「发票」命中长标题）
      const entResult = await session.run(
        `MATCH (e:KnowledgeEntity)
         WHERE any(kw IN $kws WHERE
           toLower(e.name) = toLower(kw)
           OR toLower(replace(replace(e.name, '《', ''), '》', '')) STARTS WITH toLower(kw)
           OR toLower(e.name) ENDS WITH toLower(kw)
           OR any(a IN coalesce(e.aliases, []) WHERE
             toLower(toString(a)) = toLower(kw)
             OR toLower(toString(a)) STARTS WITH toLower(kw)
             OR toLower(toString(a)) ENDS WITH toLower(kw)
           )
         )
         AND (
           $unrestricted OR EXISTS {
             MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e)
             WHERE ${neo4jDocumentAccessWhere('d')}
           }
         )
         RETURN e.name AS name, e.type AS type, e.description AS description
         ORDER BY
           CASE
             WHEN any(kw IN $kws WHERE toLower(e.name) = toLower(kw)) THEN 0
             WHEN any(kw IN $kws WHERE toLower(e.name) STARTS WITH toLower(kw)
               OR toLower(e.name) ENDS WITH toLower(kw)) THEN 1
             ELSE 2
           END,
           size(e.name)
         LIMIT $limit`,
        { kws, limit: neo4j.int(cap), ...vis },
      );
      const entities: GraphChatHit['entities'] = entResult.records.map((r) => ({
        name: r.get('name') as string,
        type: (r.get('type') as string) ?? null,
        description: (r.get('description') as string) ?? null,
      }));
      const names = entities.map((entity) => entity.name);
      if (!names.length) {
        this.logger.log(`图谱对话检索无实体：kws=${kws.join('/')}`);
        return empty;
      }

      // 只取本轮命中实体之间的边，不要扩到图上其它节点
      const relResult = await session.run(
        `MATCH (a:KnowledgeEntity)-[r:RELATED_TO]->(b:KnowledgeEntity)
         WHERE a.name IN $names AND b.name IN $names
           AND ${neo4jRelationAccessWhere('r')}
         RETURN a.name AS source,
                CASE
                  WHEN r.relation IS NULL OR r.relation = ''
                    OR r.relation = 'RELATED_TO' THEN '关联'
                  ELSE r.relation
                END AS relation,
                b.name AS target,
                r.sourceChunkIds AS sourceChunkIds`,
        { names, ...vis },
      );
      const seen = new Set<string>();
      const relations: GraphChatHit['relations'] = [];
      for (const record of relResult.records) {
        const source = record.get('source') as string;
        const relation = record.get('relation') as string;
        const target = record.get('target') as string;
        const key = `${source}\t${relation}\t${target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        relations.push({
          source,
          relation,
          target,
          sourceChunkIds: (record.get('sourceChunkIds') as string[] | null) ?? [],
        });
      }

      // 这些实体来自哪些当前用户可见的文档（给前端/模型当来源，不当制度原文）
      const docResult = await session.run(
        `MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity)
         WHERE e.name IN $names
           AND ${neo4jDocumentAccessWhere('d')}
         RETURN DISTINCT d.id AS documentId, d.title AS title
         LIMIT $limit`,
        { names, limit: neo4j.int(cap), ...vis },
      );
      const documents: GraphChatHit['documents'] = docResult.records.map((r) => ({
        documentId: r.get('documentId') as string,
        title: (r.get('title') as string) ?? '',
      }));

      this.logger.log(
        `图谱对话检索：kws=${kws.join('/')} entities=${entities.length} rels=${relations.length}`,
      );
      return { query: kws.join(' / '), entities, relations, documents };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`图谱对话检索失败：${message}`);
      return { ...empty, error: message };
    } finally {
      await session.close();
    }
  }

  /**
   * 图谱可视化（feat-v10）：实体节点全量列表，按提及次数倒序。
   * `listEntities` 的可视化版——不返回 mentions 计数、上限放宽到 500。
   */
  async listNodes(type?: string, limit = 200, scope?: DocumentAccessScope): Promise<GraphNode[]> {
    if (!this.isAvailable()) return [];
    const cap = Math.min(Math.max(limit, 1), 500);
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[m:MENTIONS]->(e:KnowledgeEntity)
         WHERE (${neo4jDocumentAccessWhere('d')})
           AND ($type IS NULL OR $type = '' OR e.type = $type)
         RETURN e.name AS name, e.type AS type, e.description AS description,
                count(m) AS mentions
         ORDER BY mentions DESC, name
         LIMIT $limit`,
        { type: type ?? null, limit: neo4j.int(cap), ...neo4jAccessParams(scope) },
      );
      return result.records.map((r) => ({
        id: r.get('name'),
        name: r.get('name'),
        type: r.get('type') ?? 'CONCEPT',
        description: r.get('description') ?? null,
      }));
    } finally {
      await session.close();
    }
  }

  /**
   * 图谱可视化（feat-v10）：实体间 RELATED_TO 边全量列表，按权重倒序。
   * 节点 + 边拼起来即画图首屏的初始视图。
   */
  async listEdges(limit = 500, scope?: DocumentAccessScope): Promise<GraphEdge[]> {
    if (!this.isAvailable()) return [];
    const cap = Math.min(Math.max(limit, 1), 1000);
    const session = this.driver!.session();
    try {
      const result = await session.run(
        `MATCH (a:KnowledgeEntity)-[r:RELATED_TO]->(b:KnowledgeEntity)
         WHERE ${neo4jRelationAccessWhere('r')}
         RETURN a.name AS source, b.name AS target,
                r.relation AS relation, r.weight AS weight,
                r.sourceChunkIds AS sourceChunkIds
         ORDER BY r.weight DESC
         LIMIT $limit`,
        { limit: neo4j.int(cap), ...neo4jAccessParams(scope) },
      );
      return result.records.map((r) => ({
        source: r.get('source'),
        target: r.get('target'),
        relation: r.get('relation') ?? 'RELATED_TO',
        weight: toNum(r.get('weight')) || 0.5,
        sourceChunkIds: (r.get('sourceChunkIds') as string[] | null) ?? [],
      }));
    } finally {
      await session.close();
    }
  }

  /**
   * 图谱全景数据查询（GET /kg/overview）
   *
   * 渐进式探索型知识图谱核心接口：
   * - 默认以核心实体关系骨架为主视图（按跨文档频次 + 关系度数 + 提及次数综合排序取 Top-K），
   *   避免单篇文档全实体平铺导致的“毛球”；
   * - 支持 scope（all / public / team / mine）、categoryId、documentId 单篇钻取与 includeDocuments 文档图层开关；
   * - 明确返回 neo4jAvailable，供前端区分「Neo4j 不可用降级」与「正常无数据/无权限空态」。
   */
  async getOverview(
    params: {
      scope?: GraphViewScope;
      categoryId?: string;
      documentId?: string;
      keyword?: string;
      entityType?: string;
      from?: string;
      to?: string;
      includeDocuments?: boolean;
      entityLimit?: number;
      docLimit?: number;
    },
    scope?: DocumentAccessScope,
  ): Promise<GraphOverview> {
    const viewScope: GraphViewScope = params.scope ?? 'all';
    const includeDocuments = Boolean(params.includeDocuments);
    if (!this.isAvailable()) {
      this.logger.warn('跳过图谱全景查询（Neo4j 不可用），返回降级空骨架');
      return emptyOverview({
        neo4jAvailable: false,
        scope: viewScope,
        includeDocuments,
      });
    }

    const kw = params.keyword?.trim() ?? '';
    const entityType = params.entityType?.trim() || null;
    const categoryId = params.categoryId?.trim() || null;
    const documentId = params.documentId?.trim() || null;
    const from = params.from?.trim() || null;
    const to = params.to?.trim() || null;
    const entityLimit = Math.min(Math.max(params.entityLimit ?? 40, 5), 120);
    const docLimit = Math.min(Math.max(params.docLimit ?? 50, 1), 100);

    const baseParams = {
      ...neo4jAccessParams(scope),
      viewScope,
      categoryId,
      documentId,
      from,
      to,
      kw,
      entityType,
    };

    const docWhere = (alias = 'd') =>
      neo4jVisibleSlicedDocWhere(alias, {
        includeDocumentId: true,
        includeDateRange: true,
      });
    const sidebarDocWhere = (alias = 'd') =>
      neo4jVisibleSlicedDocWhere(alias, {
        includeDocumentId: false,
        includeDateRange: true,
      });
    const relWhere = (alias = 'r') =>
      neo4jSlicedRelationWhere(alias, {
        includeDocumentId: true,
        includeDateRange: true,
      });

    const session = this.driver!.session();

    try {
      // 1. 当前范围与切片内的规模统计
      const statsResult = await session.run(
        `
        OPTIONAL MATCH (d:KnowledgeDocument)
        WHERE ${docWhere('d')}
        WITH count(DISTINCT d) AS documentCount
        OPTIONAL MATCH (d2:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity)
        WHERE ${docWhere('d2')}
        WITH documentCount, count(DISTINCT e) AS entityCount
        OPTIONAL MATCH (a:KnowledgeEntity)-[rel:RELATED_TO]->(b:KnowledgeEntity)
        WHERE a.name <> b.name AND ${relWhere('rel')}
        WITH documentCount, entityCount, count(DISTINCT rel) AS relatedCount
        OPTIONAL MATCH (d3:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[m:MENTIONS]->(:KnowledgeEntity)
        WHERE ${docWhere('d3')}
        RETURN documentCount, entityCount, relatedCount, count(m) AS mentionCount
        `,
        baseParams,
      );
      const statsRow = statsResult.records[0];
      const documentCount = toNum(statsRow?.get('documentCount'));
      const entityCount = toNum(statsRow?.get('entityCount'));
      const relatedCount = toNum(statsRow?.get('relatedCount'));
      const mentionCount = toNum(statsRow?.get('mentionCount'));

      // 2. 当前范围内的实体类型分布
      const typeRows = await session.run(
        `
        MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity)
        WHERE ${docWhere('d')}
          AND e.type IS NOT NULL AND e.type <> ''
        RETURN e.type AS type, count(DISTINCT e.name) AS count
        ORDER BY count DESC, type ASC
        `,
        baseParams,
      );
      const entityTypes = typeRows.records.map((record) => ({
        type: String(record.get('type')),
        count: toNum(record.get('count')),
      }));

      // 3. 左侧导航栏已入图文档列表（保留当前 scope/category/time 范围，不因单篇聚焦清空侧栏）
      const docListRows = await session.run(
        `
        MATCH (d:KnowledgeDocument)
        WHERE ${sidebarDocWhere('d')}
        WITH d
        ORDER BY d.updatedAt DESC
        LIMIT $docLimit
        OPTIONAL MATCH (d)-[:HAS_CHUNK]->(c:DocumentChunk)
        OPTIONAL MATCH (c)-[:MENTIONS]->(e:KnowledgeEntity)
        RETURN d.id AS id, d.title AS title, d.summary AS summary,
               d.categoryId AS categoryId, d.tags AS tags,
               coalesce(d.isPublic, false) AS isPublic,
               d.teamId AS teamId, d.authorId AS authorId,
               toString(d.updatedAt) AS updatedAt,
               count(DISTINCT c) AS chunkCount,
               count(DISTINCT e) AS entityCount
        ORDER BY updatedAt DESC
        `,
        { ...baseParams, docLimit: neo4j.int(docLimit) },
      );

      const mapDocSummary = (record: (typeof docListRows.records)[number]): GraphDocumentSummary => ({
        id: String(record.get('id')),
        title: String(record.get('title') ?? ''),
        summary: (record.get('summary') as string) || null,
        categoryId: (record.get('categoryId') as string) ?? null,
        tags: splitTags(record.get('tags')),
        isPublic: Boolean(record.get('isPublic')),
        teamId: (record.get('teamId') as string) ?? null,
        authorId: (record.get('authorId') as string) ?? null,
        updatedAt: (record.get('updatedAt') as string) ?? null,
        chunkCount: toNum(record.get('chunkCount')),
        entityCount: toNum(record.get('entityCount')),
      });

      const documents = docListRows.records.map(mapDocSummary);
      const recentNodes = documents.slice(0, 8).map((doc) => ({
        id: `doc:${doc.id}`,
        name: doc.title,
        kind: 'document',
        updatedAt: doc.updatedAt,
      }));

      // 若处于单篇聚焦模式，定位聚焦文档摘要（优先复用侧栏结果，超出上限时回查单篇）
      let focusedDocument: GraphDocumentSummary | null = null;
      if (documentId) {
        focusedDocument = documents.find((doc) => doc.id === documentId) ?? null;
        if (!focusedDocument) {
          const focusedRows = await session.run(
            `
            MATCH (d:KnowledgeDocument)
            WHERE ${docWhere('d')}
            OPTIONAL MATCH (d)-[:HAS_CHUNK]->(c:DocumentChunk)
            OPTIONAL MATCH (c)-[:MENTIONS]->(e:KnowledgeEntity)
            RETURN d.id AS id, d.title AS title, d.summary AS summary,
                   d.categoryId AS categoryId, d.tags AS tags,
                   coalesce(d.isPublic, false) AS isPublic,
                   d.teamId AS teamId, d.authorId AS authorId,
                   toString(d.updatedAt) AS updatedAt,
                   count(DISTINCT c) AS chunkCount,
                   count(DISTINCT e) AS entityCount
            LIMIT 1
            `,
            baseParams,
          );
          if (focusedRows.records[0]) {
            focusedDocument = mapDocSummary(focusedRows.records[0]);
          }
        }
      }

      // 4. 核心骨架 Top-K 实体排序：综合跨文档频次、关系度数与提及次数
      const coreRows = await session.run(
        `
        MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[m:MENTIONS]->(e:KnowledgeEntity)
        WHERE ${docWhere('d')}
          AND ($entityType IS NULL OR e.type = $entityType)
          AND (
            $kw = ''
            OR toLower(coalesce(e.name, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(e.description, '')) CONTAINS toLower($kw)
            OR any(a IN coalesce(e.aliases, []) WHERE toLower(toString(a)) CONTAINS toLower($kw))
            OR toLower(coalesce(d.title, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(d.summary, '')) CONTAINS toLower($kw)
            OR toLower(coalesce(d.tags, '')) CONTAINS toLower($kw)
          )
        WITH e, count(DISTINCT d) AS docCount, count(m) AS mentions
        WITH e, docCount, mentions,
             COUNT {
               MATCH (e)-[r:RELATED_TO]-(other:KnowledgeEntity)
               WHERE other.name <> e.name AND ${relWhere('r')}
             } AS relDegree
        RETURN e.name AS name, e.type AS type, e.description AS description,
               coalesce(e.aliases, []) AS aliases,
               docCount, mentions, relDegree,
               (docCount * 5 + relDegree * 3 + mentions) AS score
        ORDER BY score DESC, mentions DESC, name ASC
        LIMIT $entityLimit
        `,
        { ...baseParams, entityLimit: neo4j.int(entityLimit) },
      );

      const nodeMap = new Map<string, GraphViewNode>();
      const edgeMap = new Map<string, GraphViewEdge>();
      const coreNames: string[] = [];

      const addEdge = (
        source: string,
        target: string,
        relation: string,
        kind: 'mentions' | 'related' | 'tagged',
        weight?: number,
      ) => {
        const key = `${kind}|${source}|${target}|${relation}`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, {
            source,
            target,
            relation,
            kind,
            ...(weight !== undefined ? { weight } : {}),
          });
        }
      };

      const topEntities: GraphOverview['topEntities'] = [];

      for (const record of coreRows.records) {
        const name = String(record.get('name'));
        const type = (record.get('type') as string) ?? 'CONCEPT';
        const description = (record.get('description') as string) || null;
        const aliases = ((record.get('aliases') as unknown[]) ?? [])
          .map((item) => String(item).trim())
          .filter(Boolean);
        const docCount = toNum(record.get('docCount'));
        const mentions = toNum(record.get('mentions'));
        const relDegree = toNum(record.get('relDegree'));

        coreNames.push(name);
        nodeMap.set(`entity:${name}`, {
          id: `entity:${name}`,
          name,
          kind: 'entity',
          type,
          description,
          aliases,
          docCount,
          mentions,
          relDegree,
        });

        if (topEntities.length < 5) {
          topEntities.push({
            name,
            type,
            degree: mentions,
            docCount,
            relDegree,
            mentions,
          });
        }
      }

      // 5. 核心实体之间的高权重语义关系边
      if (coreNames.length > 0) {
        const relatedRows = await session.run(
          `
          MATCH (a:KnowledgeEntity)-[r:RELATED_TO]->(b:KnowledgeEntity)
          WHERE a.name IN $names AND b.name IN $names
            AND a.name <> b.name
            AND ${relWhere('r')}
          RETURN a.name AS source, b.name AS target,
                 coalesce(r.relation, 'RELATED_TO') AS relation,
                 coalesce(r.weight, 0.5) AS weight
          ORDER BY weight DESC
          LIMIT 240
          `,
          { ...baseParams, names: coreNames },
        );
        for (const record of relatedRows.records) {
          const source = `entity:${record.get('source') as string}`;
          const target = `entity:${record.get('target') as string}`;
          const relation = (record.get('relation') as string) || 'RELATED_TO';
          const weight = toNum(record.get('weight')) || 0.5;
          addEdge(source, target, relation, 'related', weight);
        }
      }

      // 6. 文档图层（按需开启）：将提及核心实体的文档节点与 MENTIONS 边叠加到画布
      if (includeDocuments) {
        const mentionDocRows = await session.run(
          `
          MATCH (d:KnowledgeDocument)
          WHERE ${docWhere('d')}
            AND (
              $kw = ''
              OR toLower(coalesce(d.title, '')) CONTAINS toLower($kw)
              OR toLower(coalesce(d.summary, '')) CONTAINS toLower($kw)
              OR toLower(coalesce(d.tags, '')) CONTAINS toLower($kw)
              OR EXISTS {
                MATCH (d)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e0:KnowledgeEntity)
                WHERE e0.name IN $names
              }
            )
          WITH d ORDER BY d.updatedAt DESC LIMIT $docLimit
          OPTIONAL MATCH (d)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity)
          WHERE e.name IN $names
          RETURN d.id AS docId, d.title AS docTitle, d.summary AS summary,
                 toString(d.updatedAt) AS updatedAt,
                 collect(DISTINCT e.name) AS entityNames
          `,
          { ...baseParams, names: coreNames, docLimit: neo4j.int(docLimit) },
        );

        for (const record of mentionDocRows.records) {
          const docId = String(record.get('docId'));
          const docNodeId = `doc:${docId}`;
          nodeMap.set(docNodeId, {
            id: docNodeId,
            name: String(record.get('docTitle') ?? ''),
            kind: 'document',
            type: 'DOCUMENT',
            documentId: docId,
            updatedAt: (record.get('updatedAt') as string) ?? null,
            description: (record.get('summary') as string) || null,
          });

          const linkedEntities = (record.get('entityNames') as Array<string | null>) ?? [];
          for (const entityName of linkedEntities) {
            if (!entityName) continue;
            const entityId = `entity:${entityName}`;
            if (nodeMap.has(entityId)) {
              addEdge(docNodeId, entityId, '提及', 'mentions');
            }
          }
        }
      }

      const nodes = [...nodeMap.values()];
      const edges = [...edgeMap.values()];
      const tagCount = nodes.filter((n) => n.kind === 'tag').length;

      return {
        neo4jAvailable: true,
        scope: viewScope,
        includeDocuments,
        focusedDocument,
        documents,
        nodes,
        edges,
        stats: {
          nodeCount: nodes.length,
          edgeCount: edges.length,
          documentCount,
          entityCount,
          tagCount,
          mentionCount,
          relatedCount,
          entityTypes,
        },
        topEntities,
        recentNodes,
        entityTypes: entityTypes.map((t) => t.type),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`图谱全景查询失败，返回降级空骨架：${message}`);
      return emptyOverview({
        neo4jAvailable: false,
        scope: viewScope,
        includeDocuments,
      });
    } finally {
      await session.close();
    }
  }

  /**
   * 实体详情与原文溯源（GET /kg/entity-detail）
   *
   * 严格按当前用户 retrieve 权限与视图切片过滤实体、关联关系及命中原文分块（DocumentChunk）。
   */
  async getEntityDetail(
    params: {
      name: string;
      scope?: GraphViewScope;
      categoryId?: string;
      documentId?: string;
      chunkLimit?: number;
      relationLimit?: number;
    },
    scope?: DocumentAccessScope,
  ): Promise<GraphEntityDetail> {
    if (!this.isAvailable()) {
      return {
        neo4jAvailable: false,
        entity: null,
        relations: [],
        sources: [],
      };
    }

    const name = params.name.trim();
    const viewScope: GraphViewScope = params.scope ?? 'all';
    const categoryId = params.categoryId?.trim() || null;
    const documentId = params.documentId?.trim() || null;
    const chunkLimit = Math.min(Math.max(params.chunkLimit ?? 8, 1), 30);
    const relationLimit = Math.min(Math.max(params.relationLimit ?? 30, 1), 100);

    const queryParams = {
      ...neo4jAccessParams(scope),
      name,
      viewScope,
      categoryId,
      documentId,
    };

    const docWhere = neo4jVisibleSlicedDocWhere('d');
    const relWhere = neo4jSlicedRelationWhere('r');
    const session = this.driver!.session();

    try {
      const entityRes = await session.run(
        `
        MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[m:MENTIONS]->(e:KnowledgeEntity {name: $name})
        WHERE ${docWhere}
        RETURN e.name AS name, e.type AS type, e.description AS description,
               coalesce(e.aliases, []) AS aliases,
               count(DISTINCT d) AS docCount, count(m) AS mentions
        `,
        queryParams,
      );
      const entityRow = entityRes.records[0];
      const mentions = toNum(entityRow?.get('mentions'));
      if (!entityRow || mentions === 0) {
        return {
          neo4jAvailable: true,
          entity: null,
          relations: [],
          sources: [],
        };
      }

      const entity: NonNullable<GraphEntityDetail['entity']> = {
        name: String(entityRow.get('name')),
        type: (entityRow.get('type') as string) ?? 'CONCEPT',
        description: (entityRow.get('description') as string) || null,
        aliases: ((entityRow.get('aliases') as unknown[]) ?? [])
          .map((item) => String(item).trim())
          .filter(Boolean),
        mentions,
        docCount: toNum(entityRow.get('docCount')),
      };

      const relRes = await session.run(
        `
        MATCH (a:KnowledgeEntity {name: $name})-[r:RELATED_TO]-(b:KnowledgeEntity)
        WHERE a.name <> b.name AND ${relWhere}
        RETURN b.name AS name, b.type AS type, b.description AS description,
               coalesce(r.relation, 'RELATED_TO') AS relation,
               coalesce(r.weight, 0.5) AS weight,
               coalesce(r.sourceChunkIds, []) AS sourceChunkIds,
               (startNode(r) = a) AS outbound
        ORDER BY weight DESC, name ASC
        LIMIT $relationLimit
        `,
        { ...queryParams, relationLimit: neo4j.int(relationLimit) },
      );

      const relations: GraphNeighbor[] = relRes.records.map((r) => ({
        entity: {
          name: String(r.get('name')),
          type: (r.get('type') as string) ?? 'CONCEPT',
          description: (r.get('description') as string) || null,
          mentions: 0,
        },
        relation: (r.get('relation') as string) || 'RELATED_TO',
        weight: toNum(r.get('weight')) || 0.5,
        sourceChunkIds: (r.get('sourceChunkIds') as string[] | null) ?? [],
        direction: r.get('outbound') ? 'out' : 'in',
      }));

      const chunkRes = await session.run(
        `
        MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(c:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity {name: $name})
        WHERE ${docWhere}
        RETURN d.id AS documentId, d.title AS title, d.summary AS summary,
               d.categoryId AS categoryId, toString(d.updatedAt) AS updatedAt,
               coalesce(d.isPublic, false) AS isPublic,
               c.chunkId AS chunkId, c.heading AS heading,
               c.content AS content, coalesce(c.chunkIndex, 0) AS chunkIndex
        ORDER BY d.updatedAt DESC, c.chunkIndex ASC
        LIMIT $chunkLimit
        `,
        { ...queryParams, chunkLimit: neo4j.int(chunkLimit) },
      );

      const sourceMap = new Map<string, GraphEntitySourceDoc>();
      for (const r of chunkRes.records) {
        const docId = String(r.get('documentId'));
        let doc = sourceMap.get(docId);
        if (!doc) {
          doc = {
            documentId: docId,
            title: String(r.get('title') ?? ''),
            summary: (r.get('summary') as string) || null,
            categoryId: (r.get('categoryId') as string) ?? null,
            updatedAt: (r.get('updatedAt') as string) ?? null,
            isPublic: Boolean(r.get('isPublic')),
            chunks: [],
          };
          sourceMap.set(docId, doc);
        }
        const chunkId = String(r.get('chunkId'));
        if (!doc.chunks.some((item) => item.chunkId === chunkId)) {
          doc.chunks.push({
            chunkId,
            heading: (r.get('heading') as string) || null,
            content: String(r.get('content') ?? ''),
            chunkIndex: toNum(r.get('chunkIndex')),
          });
        }
      }

      return {
        neo4jAvailable: true,
        entity,
        relations,
        sources: [...sourceMap.values()],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`实体详情溯源查询失败：name=${name}, ${message}`);
      return {
        neo4jAvailable: false,
        entity: null,
        relations: [],
        sources: [],
      };
    } finally {
      await session.close();
    }
  }

  /**
   * 实体 1~2 跳邻居子图展开（GET /kg/subgraph）
   *
   * 供画布「展开 1 跳邻居 / 展开 2 跳邻居 / 仅聚焦子图」使用，
   * 每一步拓展均受当前用户 retrieve 权限与视图切片约束。
   */
  async expandEntitySubgraph(
    params: {
      name: string;
      hops?: number;
      limit?: number;
      scope?: GraphViewScope;
      categoryId?: string;
      documentId?: string;
    },
    scope?: DocumentAccessScope,
  ): Promise<GraphSubgraph> {
    const center = params.name.trim();
    const hops = params.hops === 2 ? 2 : 1;
    const limit = Math.min(Math.max(params.limit ?? 25, 5), 80);

    if (!this.isAvailable()) {
      return {
        neo4jAvailable: false,
        center,
        hops,
        nodes: [],
        edges: [],
      };
    }

    const viewScope: GraphViewScope = params.scope ?? 'all';
    const categoryId = params.categoryId?.trim() || null;
    const documentId = params.documentId?.trim() || null;

    const queryParams = {
      ...neo4jAccessParams(scope),
      name: center,
      viewScope,
      categoryId,
      documentId,
    };

    const docWhere = neo4jVisibleSlicedDocWhere('d');
    const relWhere = neo4jSlicedRelationWhere('r');
    const session = this.driver!.session();

    try {
      const centerRes = await session.run(
        `
        MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[m:MENTIONS]->(e:KnowledgeEntity {name: $name})
        WHERE ${docWhere}
        RETURN e.name AS name, e.type AS type, e.description AS description,
               coalesce(e.aliases, []) AS aliases,
               count(DISTINCT d) AS docCount, count(m) AS mentions
        `,
        queryParams,
      );
      const centerRow = centerRes.records[0];
      if (!centerRow || toNum(centerRow.get('mentions')) === 0) {
        return {
          neo4jAvailable: true,
          center,
          hops,
          nodes: [],
          edges: [],
        };
      }

      const nodeMap = new Map<string, GraphViewNode>();
      const registerEntity = (row: (typeof centerRes.records)[number]) => {
        const name = String(row.get('name'));
        const id = `entity:${name}`;
        if (!nodeMap.has(id)) {
          nodeMap.set(id, {
            id,
            name,
            kind: 'entity',
            type: (row.get('type') as string) ?? 'CONCEPT',
            description: (row.get('description') as string) || null,
            aliases: ((row.get('aliases') as unknown[]) ?? [])
              .map((item) => String(item).trim())
              .filter(Boolean),
            docCount: toNum(row.get('docCount')),
            mentions: toNum(row.get('mentions')),
          });
        }
        return name;
      };

      const centerName = registerEntity(centerRow);

      // 第 1 跳邻居
      const hop1Limit = Math.max(1, limit - 1);
      const hop1Res = await session.run(
        `
        MATCH (a:KnowledgeEntity {name: $name})-[r:RELATED_TO]-(b:KnowledgeEntity)
        WHERE a.name <> b.name AND ${relWhere}
        WITH b, max(coalesce(r.weight, 0.5)) AS maxWeight
        RETURN b.name AS name, b.type AS type, b.description AS description,
               coalesce(b.aliases, []) AS aliases,
               0 AS docCount, 0 AS mentions
        ORDER BY maxWeight DESC, name ASC
        LIMIT $hopLimit
        `,
        { ...queryParams, hopLimit: neo4j.int(hop1Limit) },
      );

      const hop1Names: string[] = [];
      for (const row of hop1Res.records) {
        const n = registerEntity(row);
        if (n !== centerName) hop1Names.push(n);
      }

      // 第 2 跳邻居（按剩余节点预算补充）
      if (hops === 2 && hop1Names.length > 0 && nodeMap.size < limit) {
        const existingNames = [...nodeMap.values()].map((n) => n.name);
        const remaining = limit - nodeMap.size;
        const hop2Res = await session.run(
          `
          MATCH (a:KnowledgeEntity)-[r:RELATED_TO]-(b:KnowledgeEntity)
          WHERE a.name IN $frontier
            AND NOT b.name IN $existing
            AND a.name <> b.name
            AND ${relWhere}
          WITH b, max(coalesce(r.weight, 0.5)) AS maxWeight
          RETURN b.name AS name, b.type AS type, b.description AS description,
                 coalesce(b.aliases, []) AS aliases,
                 0 AS docCount, 0 AS mentions
          ORDER BY maxWeight DESC, name ASC
          LIMIT $hopLimit
          `,
          {
            ...queryParams,
            frontier: hop1Names,
            existing: existingNames,
            hopLimit: neo4j.int(remaining),
          },
        );
        for (const row of hop2Res.records) {
          registerEntity(row);
        }
      }

      const collectedNames = [...nodeMap.values()].map((n) => n.name);
      const edgeRes = await session.run(
        `
        MATCH (a:KnowledgeEntity)-[r:RELATED_TO]->(b:KnowledgeEntity)
        WHERE a.name IN $names AND b.name IN $names
          AND a.name <> b.name
          AND ${relWhere}
        RETURN a.name AS source, b.name AS target,
               coalesce(r.relation, 'RELATED_TO') AS relation,
               coalesce(r.weight, 0.5) AS weight
        ORDER BY weight DESC
        LIMIT 200
        `,
        { ...queryParams, names: collectedNames },
      );

      const edgeMap = new Map<string, GraphViewEdge>();
      for (const row of edgeRes.records) {
        const source = `entity:${row.get('source') as string}`;
        const target = `entity:${row.get('target') as string}`;
        const relation = (row.get('relation') as string) || 'RELATED_TO';
        const weight = toNum(row.get('weight')) || 0.5;
        const key = `related|${source}|${target}|${relation}`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, {
            source,
            target,
            relation,
            kind: 'related',
            weight,
          });
        }
      }

      return {
        neo4jAvailable: true,
        center: centerName,
        hops,
        nodes: [...nodeMap.values()],
        edges: [...edgeMap.values()],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`实体子图展开失败：name=${center}, hops=${hops}, ${message}`);
      return {
        neo4jAvailable: false,
        center,
        hops,
        nodes: [],
        edges: [],
      };
    } finally {
      await session.close();
    }
  }

  /**
   * 计算当前用户权限与视图切片下的知识图谱覆盖率（GET /kg/coverage）
   *
   * 对照 PostgreSQL 中当前范围已发布文档集合与 Neo4j 已入图文档集合。
   * 管理员额外可见 Neo4j 孤儿文档节点计数（orphanCount），普通用户返回 null。
   */
  async getCoverage(
    params: {
      scope?: GraphViewScope;
      categoryId?: string;
    },
    scope?: DocumentAccessScope,
    isAdmin = false,
  ): Promise<GraphCoverage> {
    const viewScope: GraphViewScope = params.scope ?? 'all';
    const categoryId = params.categoryId?.trim() || null;

    const publishedDocIds = await this.loadVisiblePublishedDocIds(
      viewScope,
      categoryId,
      scope,
    );
    const publishedCount = publishedDocIds.length;

    if (!this.isAvailable()) {
      return {
        neo4jAvailable: false,
        scope: viewScope,
        publishedCount,
        indexedCount: 0,
        missingCount: publishedCount,
        coverageRate: 0,
        orphanCount: null,
      };
    }

    const session = this.driver!.session();
    try {
      let indexedCount = 0;
      if (publishedDocIds.length > 0) {
        const res = await session.run(
          `MATCH (d:KnowledgeDocument)
           WHERE d.id IN $ids
           RETURN count(DISTINCT d) AS cnt`,
          { ids: publishedDocIds },
        );
        indexedCount = toNum(res.records[0]?.get('cnt'));
      }

      let orphanCount: number | null = null;
      if (isAdmin && this.em) {
        const neo4jRes = await session.run(
          `MATCH (d:KnowledgeDocument) RETURN d.id AS id`,
        );
        const neo4jIds = neo4jRes.records
          .map((r) => r.get('id') as string | null)
          .filter((id): id is string => Boolean(id));
        if (neo4jIds.length === 0) {
          orphanCount = 0;
        } else {
          const activeRows = await this.em.find(DocumentEntity, {
            where: { deleted: false, status: DocumentStatus.Published },
            select: { id: true },
          });
          const activeSet = new Set(activeRows.map((row) => row.id));
          orphanCount = neo4jIds.filter((id) => !activeSet.has(id)).length;
        }
      }

      const missingCount = Math.max(0, publishedCount - indexedCount);
      const coverageRate =
        publishedCount > 0
          ? Number((indexedCount / publishedCount).toFixed(4))
          : 1;

      return {
        neo4jAvailable: true,
        scope: viewScope,
        publishedCount,
        indexedCount,
        missingCount,
        coverageRate,
        orphanCount,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`计算图谱覆盖率失败：${message}`);
      return {
        neo4jAvailable: false,
        scope: viewScope,
        publishedCount,
        indexedCount: 0,
        missingCount: publishedCount,
        coverageRate: 0,
        orphanCount: null,
      };
    } finally {
      await session.close();
    }
  }

  /**
   * 管理员治理：清理 Neo4j 中已与 PostgreSQL 失联的孤儿文档节点、孤儿分块与孤儿实体（POST /kg/sync-orphans）
   */
  async syncOrphans(): Promise<GraphOrphanSyncResult> {
    if (!this.isAvailable()) {
      throw new Error('Neo4j 不可用（检查 NEO4J_ENABLED 与容器状态）');
    }
    if (!this.em) {
      throw new Error('PostgreSQL EntityManager 不可用，无法校对存量文档');
    }

    const session = this.driver!.session();
    let neo4jDocIds: string[] = [];
    try {
      const res = await session.run(
        `MATCH (d:KnowledgeDocument) RETURN d.id AS id`,
      );
      neo4jDocIds = res.records
        .map((r) => r.get('id') as string | null)
        .filter((id): id is string => Boolean(id));
    } finally {
      await session.close();
    }

    const activeRows = await this.em.find(DocumentEntity, {
      where: { deleted: false, status: DocumentStatus.Published },
      select: { id: true },
    });
    const activeSet = new Set(activeRows.map((row) => row.id));
    const removedDocIds = neo4jDocIds.filter((id) => !activeSet.has(id));

    for (const orphanId of removedDocIds) {
      await this.deleteForDocument(orphanId);
    }

    // 兜底回收无所属文档的悬空块与无提及边的孤儿实体
    const cleanupSession = this.driver!.session();
    let removedOrphanChunks = 0;
    let removedOrphanEntities = 0;
    try {
      const chunkRes = await cleanupSession.run(
        `MATCH (c:DocumentChunk)
         WHERE NOT (:KnowledgeDocument)-[:HAS_CHUNK]->(c)
         WITH collect(c) AS orphans
         FOREACH (c IN orphans | DETACH DELETE c)
         RETURN size(orphans) AS removed`,
      );
      removedOrphanChunks = toNum(chunkRes.records[0]?.get('removed'));

      const entityRes = await cleanupSession.run(
        `MATCH (e:KnowledgeEntity)
         WHERE NOT (e)<-[:MENTIONS]-()
         WITH collect(e) AS orphans
         FOREACH (e IN orphans | DETACH DELETE e)
         RETURN size(orphans) AS removed`,
      );
      removedOrphanEntities = toNum(entityRes.records[0]?.get('removed'));
    } finally {
      await cleanupSession.close();
    }

    this.logger.log(
      `KG 孤儿清理完成：scanned=${neo4jDocIds.length}, removedDocs=${removedDocIds.length}, ` +
        `removedOrphanChunks=${removedOrphanChunks}, removedOrphanEntities=${removedOrphanEntities}`,
    );

    return {
      scannedNeo4jDocs: neo4jDocIds.length,
      removedDocIds,
      removedDocuments: removedDocIds.length,
      removedOrphanChunks,
      removedOrphanEntities,
    };
  }

  /** 按当前用户 retrieve 权限与视图切片查询 PostgreSQL 已发布文档 ID 集合 */
  private async loadVisiblePublishedDocIds(
    viewScope: GraphViewScope,
    categoryId: string | null,
    scope?: DocumentAccessScope,
  ): Promise<string[]> {
    if (!this.em) return [];

    const teamIds = scope?.teamIds ?? [];
    if (viewScope === 'team' && teamIds.length === 0) {
      return [];
    }

    const qb = this.em
      .createQueryBuilder(DocumentEntity, 'd')
      .select('d.id', 'id')
      .where('d.deleted = :deleted', { deleted: false })
      .andWhere('d.status = :status', { status: DocumentStatus.Published });

    if (categoryId) {
      qb.andWhere('d.category_id = :categoryId', { categoryId });
    }

    const unrestricted = !scope || scope.unrestricted;
    if (viewScope === 'public') {
      qb.andWhere('d.is_public = :isPublic', { isPublic: true });
    } else if (viewScope === 'mine') {
      qb.andWhere('d.author_id = :userId', { userId: scope?.userId ?? '' });
    } else if (viewScope === 'team') {
      qb.andWhere('d.team_id IN (:...teamIds)', { teamIds });
    } else if (!unrestricted) {
      if (teamIds.length > 0) {
        qb.andWhere(
          '(d.is_public = true OR d.author_id = :userId OR d.team_id IN (:...teamIds))',
          { userId: scope.userId, teamIds },
        );
      } else {
        qb.andWhere('(d.is_public = true OR d.author_id = :userId)', {
          userId: scope.userId,
        });
      }
    }

    const rows = await qb.getRawMany<{ id: string }>();
    return rows.map((row) => String(row.id));
  }

  /** 唯一约束：没有约束时 MERGE 会退化为全表扫描，导致图越大建图越慢 */
  private async ensureConstraints(): Promise<void> {
    if (!this.constraintsReady) {
      this.constraintsReady = this.doEnsureConstraints().catch((err) => {
        this.constraintsReady = null;
        throw err;
      });
    }
    return this.constraintsReady;
  }

  private async doEnsureConstraints(): Promise<void> {
    const session = this.driver!.session();
    try {
      await session.run(
        'CREATE CONSTRAINT kh_entity_name IF NOT EXISTS FOR (e:KnowledgeEntity) REQUIRE e.name IS UNIQUE',
      );
      await session.run(
        'CREATE CONSTRAINT kh_chunk_chunkid IF NOT EXISTS FOR (c:DocumentChunk) REQUIRE c.chunkId IS UNIQUE',
      );
      await session.run(
        'CREATE CONSTRAINT kh_document_id IF NOT EXISTS FOR (d:KnowledgeDocument) REQUIRE d.id IS UNIQUE',
      );
      this.logger.log('Neo4j 唯一约束已就绪（entity.name / chunk.chunkId / document.id）');
    } finally {
      await session.close();
    }
  }

  private async upsertDocumentNode(
    session: Session,
    doc: PipelineDocument,
  ): Promise<void> {
    await session.run(
      `MERGE (d:KnowledgeDocument {id: $id})
       SET d.title = $title, d.summary = $summary, d.categoryId = $categoryId,
           d.authorId = $authorId, d.teamId = $teamId, d.isPublic = $isPublic,
           d.status = $status, d.tags = $tags, d.updatedAt = datetime(),
           d.createdAt = coalesce(d.createdAt, datetime())`,
      {
        id: doc.id,
        title: doc.title,
        summary: doc.summary ?? '',
        categoryId: doc.categoryId ?? null,
        authorId: doc.authorId ?? null,
        teamId: doc.teamId ?? null,
        isPublic: doc.isPublic ?? false,
        status: doc.status,
        tags: doc.tags ?? null,
      },
    );
  }

  private async writeEntities(
    session: Session,
    entities: Array<{
      name: string;
      type: string;
      description?: string;
      aliases?: string[];
    }>,
  ): Promise<void> {
    if (!entities.length) return;
    await session.run(
      `UNWIND $entities AS e
       MERGE (x:KnowledgeEntity {name: e.name})
       ON CREATE SET x.type = e.type, x.description = e.description,
                     x.aliases = e.aliases, x.createdAt = datetime(),
                     x.updatedAt = datetime()
       ON MATCH SET x.updatedAt = datetime()`,
      { entities },
    );
  }

  private async writeMentions(
    session: Session,
    mentions: Array<{ chunkId: string; name: string }>,
  ): Promise<void> {
    if (!mentions.length) return;
    await session.run(
      `UNWIND $rows AS row
       MATCH (c:DocumentChunk {chunkId: row.chunkId})
       MATCH (e:KnowledgeEntity {name: row.name})
       MERGE (c)-[:MENTIONS]->(e)`,
      { rows: mentions },
    );
  }

  private async writeRelations(
    session: Session,
    relations: Array<{
      source: string;
      target: string;
      relation: string;
      weight: number;
      sourceChunkIds: string[];
    }>,
  ): Promise<void> {
    if (!relations.length) return;
    await session.run(
      `UNWIND $rels AS r
       MATCH (a:KnowledgeEntity {name: r.source})
       MATCH (b:KnowledgeEntity {name: r.target})
       MERGE (a)-[e:RELATED_TO]->(b)
       WITH e, r, (e.relation IS NULL OR e.relation = r.relation) AS compatible
       SET e.relation = coalesce(e.relation, r.relation),
           e.weight = CASE
             WHEN compatible AND (e.weight IS NULL OR r.weight > e.weight)
             THEN r.weight ELSE e.weight
           END,
           e.sourceChunkIds = CASE
             WHEN compatible THEN reduce(
               acc = [],
               cid IN coalesce(e.sourceChunkIds, []) + r.sourceChunkIds |
               CASE WHEN cid IN acc THEN acc ELSE acc + cid END
             )
             ELSE coalesce(e.sourceChunkIds, [])
           END,
           e.createdAt = coalesce(e.createdAt, datetime())`,
      { rels: relations },
    );
  }
}

/** ES / Neo4j 的 date/datetime 字段需要 ISO-8601 */
function toIso(value?: Date | string | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** neo4j-driver 返回 Integer 类型，直接当 number 用会出精度/比较问题 */
function toNum(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && 'toNumber' in (value as object)) {
    return (value as { toNumber(): number }).toNumber();
  }
  return Number(value) || 0;
}

function readNonNegativeInt(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.floor(parsed));
}

function readFailureRatio(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(1, parsed);
}
