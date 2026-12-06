import {
  Injectable,
  OnModuleInit,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In, SelectQueryBuilder } from 'typeorm';
import { nextSnowflakeId } from '../common/snowflake-id.js';
import { UserEntity } from '../user/entities/user.entity.js';
import { TeamEntity } from '../team/entities/team.entity.js';
import { CreateDocumentDto } from './dto/create-document.dto.js';
import { UpdateDocumentDto } from './dto/update-document.dto.js';
import { QueryDocumentDto } from './dto/query-document.dto.js';
import type { TransferDocumentDto } from './dto/transfer-document.dto.js';
import type {
  QueryReviewTasksDto,
  ReviewDecisionDto,
} from './dto/review.dto.js';
import { DocumentEntity } from './entities/document.entity.js';
import { DocumentViewLogEntity } from './entities/document-view-log.entity.js';
import {
  canArchive,
  canDeleteDocument,
  canEditContent,
  canPublishFrom,
  canSaveAsDraft,
  canSubmitReview,
  canWithdrawReview,
  DocumentStatus,
} from './document-status.js';
import { DocumentContentEntity } from './entities/document-content.entity.js';
import { DocumentReviewService, type ReviewTaskScopeFilter } from './document-review.service.js';
import { AuditLogService } from '../audit/audit-log.service.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { RagOrchestrator } from '../rag/rag.orchestrator.js';
import type { PipelineDocument } from '../rag/types/rag.types.js';
import { SearchIndexService } from '../search/search-index.service.js';
import { KgBuildPublisher } from '../kg/kg-build.publisher.js';
import { GraphBuildService } from '../kg/graph-build.service.js';
import { IndexOutboxService } from '../indexing/index-outbox.service.js';
import { RoleCode } from '../common/constants/roles.js';
import {
  accessFromUser,
  canEditDocumentContent,
  canManageDocumentLifecycle,
  canReadDocumentContent,
  isAdminUser,
} from './document-access.js';
import { CategoryService } from './category.service.js';
import { DocumentVersionService } from './document-version.service.js';
import { stripNullBytes } from './parser/utils/markdown.util.js';
import {
  VectorIndexService,
  type StoredDocumentChunk,
} from '../rag/vector-index.service.js';
import {
  ReviewScopeService,
  type ReviewableDocRef,
} from '../review-scope/review-scope.service.js';
import { NotificationService } from '../notification/notification.service.js';

/**
 * 文档主键为 bigint：非数字 id 直接抛 400。
 * 否则字符串 id（如测试残留在 Neo4j 的 'kg-spec-doc' 经前端回传）会直达 PG，
 * 抛出裸的 `invalid input syntax for type bigint`。
 */
function assertNumericId(id: string): void {
  if (!/^\d+$/.test(id)) {
    throw new BadRequestException(`Invalid document id: ${id}`);
  }
}

/**
 * 内部文件元数据（上传链路写入 kh_document，不暴露给 CreateDocumentDto，
 * 避免客户端伪造 object_key 等存储层字段）
 */
export interface DocumentFileInfo {
  /** 源文件直链 URL */
  fileUrl: string | null;
  /** 对象存储 Key */
  objectKey: string | null;
  /** 原始文件名 */
  fileName: string;
  /** 文件大小（字节，bigint 列统一走 string） */
  fileSize: string;
  /** 扩展名（小写） */
  fileExtension: string;
}

/** 建索引结果（RAG 向量块 / 文档搜索 / KG 图谱三条链路分别给出可用性） */
export interface IndexBuildResult {
  /** RAG 向量块是否写入成功 */
  indexed: boolean;
  /** 写入的块数 */
  chunks: number;
  /** 文档级搜索索引是否写入成功 */
  searchIndexed: boolean;
  /** KG 建图任务是否入队 */
  kgQueued: boolean;
}

/** 审核操作人（从登录态取，客户端不可传入伪造） */
export interface ReviewActor {
  reviewerId: string;
  reviewerName: string;
}

/** 清索引结果 */
export interface IndexCleanupResult {
  /** ES 向量块是否清理成功 */
  vectorsCleaned: boolean;
  /** 文档级搜索索引是否清理成功 */
  searchCleaned: boolean;
  /** KG 图谱清理任务是否入队 */
  kgDeleteQueued: boolean;
}

/**
 * 文档服务（单 PostgreSQL 存储）
 * - 元数据：kh_document
 * - 正文：kh_document_content（1:1，document_id 主键）
 * - 审核流水：kh_document_review（由 DocumentReviewService 负责读写）
 *
 * 【存储架构选型】统一采用单 PostgreSQL 存储方案：
 * 元数据与正文分表存放（`kh_document` + `kh_document_content`）。
 * 通过单库数据库事务保证原子性，彻底避免跨库双写的数据一致性补偿开销。
 *
 * 状态流转与索引联动全部收敛在本服务：
 * 本服务持有三条索引链路的编排能力，DocumentReviewService 只管审核流水表，
 * 依赖保持单向（本服务 → 审核服务），避免循环依赖。
 */
export interface DocumentChunksResult {
  documentId: string;
  documentStatus: number;
  indexed: boolean;
  totalChunks: number;
  indexedAt: string | null;
  items: StoredDocumentChunk[];
}

@Injectable()
export class DocumentService implements OnModuleInit {
  private readonly logger = new Logger(DocumentService.name);

  constructor(
    /** Postgres 实体管理器 */
    @InjectEntityManager()
    private readonly em: EntityManager,
    private readonly ragOrchestrator: RagOrchestrator,
    /** 文档级全文搜索索引（ES kh_document）；与 RAG 的 kh_chunk 互补 */
    private readonly searchIndexService: SearchIndexService,
    /** KG 建图队列生产者；KG 单块抽取实测 19~57s，必须异步投递 */
    private readonly kgBuildPublisher: KgBuildPublisher,
    /** 发布审核：审核开关判定 + 审核流水读写 */
    private readonly reviewService: DocumentReviewService,
    private readonly graphBuildService: GraphBuildService,
    /** 索引失败补偿：写入 kh_index_outbox，由 Worker 退避重试 */
    private readonly indexOutbox: IndexOutboxService,
    /** 分类树与分类名校验 */
    private readonly categories: CategoryService,
    /** 正文历史版本快照 */
    private readonly versions: DocumentVersionService,
    /** 审计日志（首页「近期操作记录」；fire-and-forget） */
    private readonly audit: AuditLogService,
    /** ES 文档切块只读查询（可选注入，兼容既有单测构造） */
    @Optional()
    private readonly vectorIndex?: VectorIndexService,
    /** 审核范围服务（可选注入，兼容既有单测构造） */
    @Optional()
    private readonly reviewScope?: ReviewScopeService,
    /** 站内通知服务（可选注入，提审时通知匹配审核员） */
    @Optional()
    private readonly notifications?: NotificationService,
  ) {}

  async onModuleInit(): Promise<void> {
    // 启动幂等执行存量回填：先探测有缺口才回填，失败只告警不阻塞服务启动
    this.safeBackfillVisibility().catch((err) => {
      this.logger.warn(
        `存量可见性回填异步执行异常：${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  /**
   * 存量数据可见性回填
   * 探测 ES kh_chunk 与 Neo4j KnowledgeDocument 的可见性缺口，
   * 对已发布文档执行原地更新，避免历史公开文档被误过滤。
   */
  async safeBackfillVisibility(): Promise<{
    missingChunks: number;
    missingKgDocs: number;
    backfilled: boolean;
  }> {
    let missingChunks = 0;
    let missingKgDocs = 0;

    try {
      if (this.ragOrchestrator?.countMissingVisibilityChunks) {
        missingChunks =
          await this.ragOrchestrator.countMissingVisibilityChunks();
      }
    } catch (err) {
      this.logger.warn(`探测 ES 存量可见性缺口失败：${err}`);
    }

    try {
      if (this.graphBuildService?.countMissingVisibilityDocs) {
        missingKgDocs =
          await this.graphBuildService.countMissingVisibilityDocs();
      }
    } catch (err) {
      this.logger.warn(`探测 KG 存量可见性缺口失败：${err}`);
    }

    if (missingChunks === 0 && missingKgDocs === 0) {
      this.logger.log('存量数据可见性字段完备，跳过回填');
      return { missingChunks: 0, missingKgDocs: 0, backfilled: false };
    }

    this.logger.log(
      `检测到存量可见性缺口：ES 缺 is_public 块数=${missingChunks}, KG 缺 isPublic 节点数=${missingKgDocs}，开始回填...`,
    );

    const docs = await this.em.find(DocumentEntity, {
      where: { deleted: false, status: DocumentStatus.Published },
      select: { id: true, isPublic: true, teamId: true, authorId: true },
    });

    if (!docs.length) {
      this.logger.log('当前无已发布文档，回填结束');
      return { missingChunks, missingKgDocs, backfilled: false };
    }

    if (missingChunks > 0 && this.ragOrchestrator?.backfillVisibility) {
      try {
        await this.ragOrchestrator.backfillVisibility(docs);
        this.logger.log(`ES 向量块可见性回填完成，覆盖 ${docs.length} 篇文档`);
      } catch (err) {
        this.logger.error(`ES 向量块可见性回填失败：${err}`);
      }
    }

    if (missingKgDocs > 0 && this.graphBuildService?.isAvailable?.()) {
      for (const doc of docs) {
        try {
          await this.graphBuildService.updateVisibility(doc.id, {
            isPublic: doc.isPublic,
            teamId: doc.teamId,
            authorId: doc.authorId,
          });
        } catch (err) {
          this.logger.warn(
            `KG 节点可见性回填失败：documentId=${doc.id}, ${err}`,
          );
        }
      }
      this.logger.log(`KG 图谱节点可见性回填完成，覆盖 ${docs.length} 篇文档`);
    }

    return { missingChunks, missingKgDocs, backfilled: true };
  }

  /** 正文编辑/发布/提审鉴权：仅文档作者本人可执行（SoD：剥离管理员默认内容编辑权） */
  private assertContentEditable(doc: DocumentEntity, actor?: AuthUser) {
    if (actor && !canEditDocumentContent(doc, actor)) {
      throw new ForbiddenException('只有文档作者可以执行此操作');
    }
  }

  /** 生命周期治理鉴权：作者本人或系统管理员可执行下架/归档/删除/撤回提审 */
  private assertLifecycleManageable(doc: DocumentEntity, actor?: AuthUser) {
    if (actor && !canManageDocumentLifecycle(doc, actor)) {
      throw new ForbiddenException('无权修改该文档');
    }
  }

  /**
   * 审计字段只能由管理员显式指定。
   * 否则可伪造作者归属或操作流水；actor 为空表示服务层内部调用，沿用原有信任模型。
   */
  private assertAuditFieldsAllowed(
    fields: { authorId?: string; createBy?: string; updateBy?: string },
    actor?: AuthUser,
  ) {
    if (!actor) return;
    const isAdmin = actor.roles?.includes(RoleCode.ADMIN) ?? false;
    if (isAdmin) return;

    if (
      fields.authorId !== undefined ||
      fields.createBy !== undefined ||
      fields.updateBy !== undefined
    ) {
      throw new ForbiddenException(
        '仅管理员可指定作者 / 创建人 / 更新人等审计字段',
      );
    }
  }

  /**
   * 创建文档
   * 流程：生成雪花 ID → 单事务内写 kh_document + kh_document_content
   *
   * 双库时代这里是「先写 Mongo 拿 _id → 写 PG → 失败补偿删 Mongo」；
   * 切单 PostgreSQL 后两表同库同事务，要么全成要么全无，补偿逻辑整体删除。
   *
   * 状态约束：只允许「草稿」或（免审模式下的）「已发布」——
   * 待审核必须由 publish / submit 发起（要留审核流水），归档是终态，都不能凭空创建。
   *
   * @param fileInfo 内部参数：上传链路传入的源文件元数据（在线创建时缺省）
   * @param actor 当前登录用户：authorId / createBy 未显式传入时自动落到操作人
   */
  async create(
    dto: CreateDocumentDto,
    fileInfo?: DocumentFileInfo,
    actor?: AuthUser,
  ) {
    const requestedStatus = dto.status ?? DocumentStatus.Draft;
    if (
      requestedStatus !== DocumentStatus.Draft &&
      requestedStatus !== DocumentStatus.Published
    ) {
      throw new BadRequestException('创建文档仅允许草稿或已发布状态');
    }
    if (
      requestedStatus === DocumentStatus.Published &&
      this.reviewService.isRequireApproval()
    ) {
      throw new BadRequestException('开启审核时请先创建草稿，再提交发布/审核');
    }

    const id = nextSnowflakeId();
    // PG 正文不接受 NUL；在入口过滤一次，字数、摘要、正文、v1 快照共用干净值
    dto.content = stripNullBytes(dto.content);
    const wordCount = this.countWords(dto.content);
    const status = requestedStatus;
    const categoryId = await this.categories.normalize(dto.categoryId);
    // 未传 summary 时，从正文截取预览作为 contentSummary
    const contentSummary = dto.summary ?? this.buildContentSummary(dto.content);

    this.assertAuditFieldsAllowed(dto, actor);

    /**
     * tx：Transaction(事务)的缩写
     */
    const saved = await this.em.transaction(async (tx) => {
      const doc = tx.create(DocumentEntity, {
        id,
        title: dto.title,
        summary: dto.summary,
        categoryId,
        teamId: dto.teamId,
        authorId: dto.authorId ?? actor?.userId ?? null,
        coverImage: dto.coverImage,
        tags: dto.tags,
        status,
        remark: dto.remark,
        isPublic: dto.isPublic ?? false,
        wordCount,
        // 源文件元数据（在线创建时为 null）
        fileUrl: fileInfo?.fileUrl ?? null,
        objectKey: fileInfo?.objectKey ?? null,
        fileName: fileInfo?.fileName ?? null,
        fileSize: fileInfo?.fileSize ?? null,
        fileExtension: fileInfo?.fileExtension ?? null,
        // 创建即发布时，记录发布时间
        publishTime: status === DocumentStatus.Published ? new Date() : null,
        createBy: dto.createBy ?? actor?.userId ?? null,
        updateBy: dto.createBy ?? actor?.userId ?? null,
        deleted: false,
      });
      const savedDoc = await tx.save(doc);

      const content = tx.create(DocumentContentEntity, {
        documentId: id,
        content: dto.content,
        contentLength: dto.content.length,
        contentSummary,
        version: 1,
        deleted: false,
      });
      await tx.save(content);

      // 与文档、正文同事务：v1 快照要么一起成功，要么一起回滚
      await this.versions.recordInitial(
        {
          documentId: id,
          version: 1,
          title: dto.title,
          content: dto.content,
          summary: dto.summary ?? null,
          userId: dto.createBy ?? actor?.userId ?? null,
        },
        tx,
      );

      return savedDoc;
    });

    // 免审模式下创建即发布，同样要建索引（Published 是索引写入的唯一入口）
    if (status === DocumentStatus.Published) {
      await this.buildIndexes(saved, dto.content);
    }

    if (actor) {
      this.audit.record({
        actor,
        action: 'create',
        targetType: 'document',
        targetId: saved.id,
        targetName: saved.title,
      });
    }
    return { ...saved, content: dto.content };
  }

  /**
   * 分页查询文档列表（只返回 Postgres 元数据，不含正文）
   * 支持按标题模糊、分类 / 团队 / 作者 / 状态筛选
   * - 默认日常视角（adminView=false）：所有角色（含 ROLE_ADMIN）按日常业务可见范围过滤，
   *   与全文搜索 / AI 问答 / 知识图谱保持口径一致（ROLE_REVIEWER 另含负责团队/分类的待审与已发布文档）；
   * - 全库管理视角（adminView=true，仅 ROLE_ADMIN 可用）：展示全库文档元数据用于合规与生命周期治理，
   *   每条附带 `contentReadable` 标识当前用户是否有权打开正文（他人私有文档为 false）。
   */
  async findAll(query: QueryDocumentDto, user?: AuthUser) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const adminView = Boolean(query.adminView);

    if (adminView && user && !isAdminUser(user)) {
      throw new ForbiddenException('仅系统管理员可使用全库管理视角');
    }

    // 默认排除已软删记录
    const qb = this.em
      .createQueryBuilder(DocumentEntity, 'doc')
      .where('doc.deleted = :deleted', { deleted: false });

    if (user && !adminView) {
      this.applyVisibility(qb, user);
    }

    // 标题模糊匹配（不区分大小写）
    if (query.title) {
      qb.andWhere('doc.title ILIKE :title', { title: `%${query.title}%` });
    }
    if (query.categoryId) {
      qb.andWhere('doc.category_id = :categoryId', {
        categoryId: query.categoryId,
      });
    }
    if (query.teamId) {
      qb.andWhere('doc.team_id = :teamId', { teamId: query.teamId });
    }
    if (query.mine) {
      qb.andWhere('doc.author_id = :authorId', {
        authorId: user?.userId ?? '',
      });
    } else if (query.authorId) {
      qb.andWhere('doc.author_id = :authorId', { authorId: query.authorId });
    }
    if (query.status !== undefined) {
      qb.andWhere('doc.status = :status', { status: query.status });
    }

    // 按创建时间倒序，再分页
    qb.orderBy('doc.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [items, total] = await qb.getManyAndCount();
    const [categoryNames, authorNames, teamNames] = await Promise.all([
      this.categories.namesByIds(items.map((item) => item.categoryId)),
      this.authorNamesByIds(items.map((item) => item.authorId)),
      this.teamNamesByIds(items.map((item) => item.teamId)),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        categoryName: item.categoryId
          ? (categoryNames.get(item.categoryId) ?? null)
          : null,
        authorName: item.authorId
          ? (authorNames.get(item.authorId) ?? null)
          : null,
        teamName: item.teamId ? (teamNames.get(item.teamId) ?? null) : null,
        contentReadable: user ? canReadDocumentContent(item, user) : true,
      })),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 给 QueryBuilder 追加「当前用户业务可见文档」条件。
   * 管理员默认同样受日常业务可见性约束，仅在显式全库管理视角或全库运营统计中跳过。
   */
  private applyVisibility(
    qb: SelectQueryBuilder<DocumentEntity>,
    user: AuthUser,
  ): void {
    const scope = accessFromUser(user, 'manage');
    if (scope.unrestricted) return;

    const params: Record<string, unknown> = {
      me: scope.userId,
      published: DocumentStatus.Published,
    };
    const branches = [
      'doc.author_id = :me',
      scope.teamIds.length
        ? '(doc.status = :published AND (doc.is_public = true OR doc.team_id IN (:...teamIds)))'
        : '(doc.status = :published AND doc.is_public = true)',
    ];
    if (scope.teamIds.length) {
      params.teamIds = scope.teamIds;
    }

    const rTeams = scope.reviewTeamIds ?? [];
    const rCats = scope.reviewCategoryIds ?? [];
    if (rTeams.length || rCats.length) {
      params.reviewStatuses = [
        DocumentStatus.PendingReview,
        DocumentStatus.Published,
      ];
      const conds: string[] = [];
      if (rTeams.length) {
        conds.push('doc.team_id IN (:...reviewTeamIds)');
        params.reviewTeamIds = rTeams;
      }
      if (rCats.length) {
        conds.push('doc.category_id IN (:...reviewCategoryIds)');
        params.reviewCategoryIds = rCats;
      }
      branches.push(
        `(doc.status IN (:...reviewStatuses) AND (${conds.join(' OR ')}))`,
      );
    }

    qb.andWhere(`(${branches.join(' OR ')})`, params);
  }

  /**
   * 概览统计（首页 5 个统计卡）：
   * - ROLE_ADMIN：保留全库运营指标统计（前端明确标注「全库运营统计」口径）；
   * - 普通成员与审核员：仅统计本人可见范围文档，防止通过数字泄露私有文档存在。
   */
  async statsOverview(user: AuthUser): Promise<{
    documentCount: number;
    viewCount: number;
    likeCount: number;
    commentCount: number;
    scope: 'all' | 'visible';
  }> {
    const qb = this.em
      .createQueryBuilder(DocumentEntity, 'doc')
      .where('doc.deleted = :deleted', { deleted: false });
    const adminScope = isAdminUser(user);
    if (!adminScope) {
      this.applyVisibility(qb, user);
    }

    const raw = await qb
      .select('COUNT(*)', 'documentCount')
      .addSelect('COALESCE(SUM(doc.view_count), 0)', 'viewCount')
      .addSelect('COALESCE(SUM(doc.like_count), 0)', 'likeCount')
      .addSelect('COALESCE(SUM(doc.comment_count), 0)', 'commentCount')
      .getRawOne<{
        documentCount: string;
        viewCount: string;
        likeCount: string;
        commentCount: string;
      }>();

    return {
      documentCount: Number(raw?.documentCount ?? 0),
      viewCount: Number(raw?.viewCount ?? 0),
      likeCount: Number(raw?.likeCount ?? 0),
      commentCount: Number(raw?.commentCount ?? 0),
      scope: adminScope ? 'all' : 'visible',
    };
  }

  /**
   * 按分类统计文档数量（首页「文档分类占比」环形图）：
   * - ROLE_ADMIN：全库运营统计；
   * - 普通成员与审核员：本人可见范围统计。未分类文档归入 categoryId=null。
   */
  async statsByCategory(user: AuthUser) {
    const qb = this.em
      .createQueryBuilder(DocumentEntity, 'doc')
      .select('doc.category_id', 'categoryId')
      .addSelect('COUNT(*)', 'count')
      .where('doc.deleted = :deleted', { deleted: false });

    if (!isAdminUser(user)) {
      this.applyVisibility(qb, user);
    }

    const rows = await qb
      .groupBy('doc.category_id')
      .getRawMany<{ categoryId: string | null; count: string }>();

    const names = await this.categories.namesByIds(
      rows.map((row) => row.categoryId),
    );
    return rows
      .map((row) => ({
        categoryId: row.categoryId ?? null,
        categoryName: row.categoryId
          ? (names.get(row.categoryId) ?? '未知分类')
          : '未分类',
        count: Number(row.count),
      }))
      .sort((a, b) => b.count - a.count);
  }

  /** 记录一次文档浏览（首页「访问趋势」数据源；埋点失败静默忽略，不影响读接口） */
  async recordView(documentId: string, userId: string): Promise<void> {
    try {
      await this.em.insert(DocumentViewLogEntity, {
        id: nextSnowflakeId(),
        documentId,
        userId,
      });
    } catch {
      // 埋点失败不能让文档读取失败，静默忽略即可
    }
  }

  /**
   * 近 N 天访问趋势（按日聚合，缺失日期补 0）
   *
   * 日期序列由 PG generate_series 生成，与数据库时区一致，避免 JS 端补零的时区偏差。
   * 不做按文档可见性过滤：趋势是系统级聚合数字，不包含任何单文档信息。
   */
  async viewTrend(days = 7): Promise<Array<{ date: string; count: number }>> {
    const safeDays = Math.min(Math.max(days, 1), 30);
    return this.em.query(
      `WITH days AS (
         SELECT generate_series(
           date_trunc('day', NOW()) - ($1::int - 1) * INTERVAL '1 day',
           date_trunc('day', NOW()),
           '1 day'
         ) AS day
       )
       SELECT TO_CHAR(d.day, 'YYYY-MM-DD') AS date,
              COUNT(v.id)::int AS count
       FROM days d
       LEFT JOIN kh_doc_view_log v
         ON v.created_at >= d.day AND v.created_at < d.day + INTERVAL '1 day'
       GROUP BY d.day
       ORDER BY d.day`,
      [safeDays],
    );
  }

  /**
   * 查询文档详情
   * @param withContent 是否附带正文（kh_document_content），默认 true
   * @param user 当前登录用户，用于读取鉴权校验
   */
  async findOne(id: string, withContent = true, user?: AuthUser) {
    assertNumericId(id);
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    if (user && !canReadDocumentContent(doc, user)) {
      throw new ForbiddenException('无权查看该文档');
    }

    const [categoryNames, authorNames, teamNames] = await Promise.all([
      this.categories.namesByIds([doc.categoryId]),
      this.authorNamesByIds([doc.authorId]),
      this.teamNamesByIds([doc.teamId]),
    ]);
    const categoryName = doc.categoryId
      ? (categoryNames.get(doc.categoryId) ?? null)
      : null;
    const authorName = doc.authorId
      ? (authorNames.get(doc.authorId) ?? null)
      : null;
    const teamName = doc.teamId ? (teamNames.get(doc.teamId) ?? null) : null;

    if (!withContent) {
      return { ...doc, categoryName, authorName, teamName };
    }

    const { content, version } = await this.loadContentRow(id);
    return {
      ...doc,
      categoryName,
      authorName,
      teamName,
      content,
      version,
    };
  }

  /** 查询文档在 ES kh_chunk 中的切块列表（排除向量，复用文档正文读取鉴权） */
  async listChunks(
    id: string,
    user?: AuthUser,
  ): Promise<DocumentChunksResult> {
    const doc = await this.findOne(id, false, user);
    if (doc.status !== DocumentStatus.Published || !this.vectorIndex) {
      return {
        documentId: doc.id,
        documentStatus: doc.status,
        indexed: false,
        totalChunks: 0,
        indexedAt: null,
        items: [],
      };
    }

    const { items, total } = await this.vectorIndex.findByDocumentId(doc.id);
    const totalChunks = Math.max(total, items[0]?.totalChunks ?? 0, items.length);
    return {
      documentId: doc.id,
      documentStatus: doc.status,
      indexed: items.length > 0,
      totalChunks,
      indexedAt: items[0]?.indexedAt ?? null,
      items,
    };
  }

  /** 批量按 ID 回填作者展示名（优先 realName，兜底 username），防 N+1 */
  private async authorNamesByIds(
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!unique.length) return new Map();
    const rows = await this.em.find(UserEntity, {
      where: { id: In(unique) },
      select: { id: true, realName: true, username: true },
    });
    return new Map(
      rows.map((u) => [u.id, u.realName?.trim() || u.username]),
    );
  }

  /** 批量按 ID 回填团队名称，防 N+1 */
  private async teamNamesByIds(
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!unique.length) return new Map();
    const rows = await this.em.find(TeamEntity, {
      where: { id: In(unique) },
      select: { id: true, teamName: true },
    });
    return new Map(rows.map((t) => [t.id, t.teamName]));
  }

  /** 读取未删除正文与当前版本号；内容行缺失时返回空串与默认 v1 */
  private async loadContentRow(
    documentId: string,
    manager: EntityManager = this.em,
  ): Promise<{ content: string; version: number }> {
    const row = await manager.findOne(DocumentContentEntity, {
      where: { documentId, deleted: false },
    });
    return {
      content: row?.content ?? '',
      version: row?.version ?? 1,
    };
  }

  /** 按 documentId 读取未删除正文；内容行缺失时返回空串（沿用历史容错语义） */
  private async loadContent(
    documentId: string,
    manager: EntityManager = this.em,
  ): Promise<string> {
    const { content } = await this.loadContentRow(documentId, manager);
    return content;
  }

  /**
   * 更新文档
   * - content 与当前正文字符串不同：更新 kh_document_content、递增 version 并记录快照
   * - content 未传或字符串相同：不生成正文版本
   * - 仅改 summary：同步更新内容表 contentSummary
   * - 其余字段只更新 Postgres 元数据
   *
   * 状态相关约束：
   * - 待审核文档禁止改正文 / 标题（否则审核通过的内容与提交时不是同一份）
   * - PATCH 不允许改 status，状态一律走 publish / archive / save-draft / 审核接口
   *   （这些接口才带索引联动，直接改 status 会留下「已发布但无索引」的脏状态）
   *
   * @param actor 当前登录用户：updateBy 未显式传入时自动落到操作人
   */
  async update(id: string, dto: UpdateDocumentDto, actor?: AuthUser) {
    assertNumericId(id);
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    this.assertContentEditable(doc, actor);

    if (dto.status !== undefined && dto.status !== doc.status) {
      throw new BadRequestException(
        '请使用 publish / archive / save-draft / 审核接口变更文档状态',
      );
    }

    const hasContentOrMetaEdit =
      dto.title !== undefined ||
      dto.content !== undefined ||
      dto.summary !== undefined ||
      dto.categoryId !== undefined ||
      dto.coverImage !== undefined ||
      dto.tags !== undefined ||
      dto.remark !== undefined;
    const isVisibilityOnlyUpdate =
      !hasContentOrMetaEdit &&
      (dto.isPublic !== undefined ||
        dto.teamId !== undefined ||
        dto.authorId !== undefined);

    if (!canEditContent(doc.status)) {
      if (!(doc.status === DocumentStatus.Published && isVisibilityOnlyUpdate)) {
        const reason =
          doc.status === DocumentStatus.PendingReview
            ? '审核中的文档不可编辑'
            : doc.status === DocumentStatus.Published
              ? '已发布文档不可直接编辑，请先下架为草稿后再修改'
              : doc.status === DocumentStatus.Archived
                ? '已归档文档不可编辑'
                : '当前文档状态不允许编辑';
        throw new BadRequestException(reason);
      }
    }

    const oldStatus = doc.status;
    const oldIsPublic = doc.isPublic;
    const oldTeamId = doc.teamId ?? null;
    const oldAuthorId = doc.authorId ?? null;
    const oldIndexedMetadata = {
      title: doc.title,
      summary: doc.summary ?? null,
      tags: doc.tags ?? null,
      categoryId: doc.categoryId ?? null,
    };
    let newContent: string | undefined;

    this.assertAuditFieldsAllowed(dto, actor);

    // PG 正文不接受 NUL；在入口过滤一次，正文行、快照、索引共用干净值
    if (dto.content !== undefined) {
      dto.content = stripNullBytes(dto.content);
    }

    // 分类合法性只读校验放事务外，避免长事务持有分类表锁
    const nextCategoryId =
      dto.categoryId !== undefined
        ? await this.categories.normalize(dto.categoryId)
        : undefined;

    const { saved, finalContent } = await this.em.transaction(async (tx) => {
      // 请求携带 content 不等于正文发生变化：加锁后按清洗后的字符串值比较。
      if (dto.content !== undefined) {
        const contentRow = await tx.findOne(DocumentContentEntity, {
          where: { documentId: id, deleted: false },
          lock: { mode: 'pessimistic_write' },
        });
        if (!contentRow) {
          throw new BadRequestException(`Document content ${id} not found`);
        }
        const previousContent = contentRow.content ?? '';
        if (dto.content !== previousContent) {
          newContent = dto.content;
          const contentSummary =
            dto.summary ?? this.buildContentSummary(dto.content);
          const previousVersion = contentRow.version > 0 ? contentRow.version : 1;
          const nextVersion = previousVersion + 1;
          contentRow.content = dto.content;
          contentRow.contentLength = dto.content.length;
          contentRow.contentSummary = contentSummary;
          contentRow.version = nextVersion;
          await tx.save(contentRow);
          doc.wordCount = this.countWords(dto.content);

          // 正文与历史快照同事务：要么都写成功，要么一起回滚
          await this.versions.recordContentChange(
            {
              previous: {
                documentId: id,
                version: previousVersion,
                title: doc.title,
                content: previousContent,
                summary: doc.summary ?? null,
                userId: actor?.userId ?? null,
              },
              next: {
                documentId: id,
                version: nextVersion,
                title: dto.title ?? doc.title,
                content: dto.content,
                summary: dto.summary ?? doc.summary ?? null,
                userId: actor?.userId ?? null,
              },
            },
            tx,
          );
        }
      }

      // 正文未变或未传正文时，显式修改摘要仍同步内容表预览字段。
      if (newContent === undefined && dto.summary !== undefined) {
        await tx.update(
          DocumentContentEntity,
          { documentId: id },
          { contentSummary: dto.summary, updatedAt: new Date() },
        );
      }

      // —— 元数据字段（有传才覆盖）——
      if (dto.title !== undefined) doc.title = dto.title;
      if (dto.summary !== undefined) doc.summary = dto.summary;
      if (dto.categoryId !== undefined) doc.categoryId = nextCategoryId ?? null;
      if (dto.teamId !== undefined) doc.teamId = dto.teamId;
      if (dto.authorId !== undefined) doc.authorId = dto.authorId;
      if (dto.coverImage !== undefined) doc.coverImage = dto.coverImage;
      if (dto.tags !== undefined) doc.tags = dto.tags;
      if (dto.remark !== undefined) doc.remark = dto.remark;
      if (dto.isPublic !== undefined) doc.isPublic = dto.isPublic;
      if (dto.updateBy !== undefined) doc.updateBy = dto.updateBy;
      else if (actor?.userId) doc.updateBy = actor.userId;

      const savedDoc = await tx.save(doc);
      return {
        saved: savedDoc,
        finalContent: newContent ?? (await this.loadContent(id, tx)),
      };
    });

    const visibilityChanged =
      saved.isPublic !== oldIsPublic ||
      (saved.teamId ?? null) !== oldTeamId ||
      // 作者也属于可见性三元组（公开 / 团队 / 作者），管理员转移作者后必须同步索引，
      // 否则新作者按 author_id 过滤仍检索不到、旧作者反而继续可见
      (saved.authorId ?? null) !== oldAuthorId;

    // 已发布文档正文或检索元数据变化后同步索引。
    // 正文实际变化才生成版本；标题等元数据变化沿用整篇重建，避免搜索索引残留旧值。
    const indexedMetadataChanged =
      saved.title !== oldIndexedMetadata.title ||
      (saved.summary ?? null) !== oldIndexedMetadata.summary ||
      (saved.tags ?? null) !== oldIndexedMetadata.tags ||
      (saved.categoryId ?? null) !== oldIndexedMetadata.categoryId;
    if (
      (newContent !== undefined || indexedMetadataChanged) &&
      oldStatus === DocumentStatus.Published &&
      !this.reviewService.isRequireApproval()
    ) {
      await this.buildIndexes(saved, finalContent, {
        kgMode: newContent !== undefined ? 'full' : 'metadata',
      });
    } else if (oldStatus === DocumentStatus.Published && visibilityChanged) {
      try {
        await this.syncVisibility(saved);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `可见性同步失败（不影响文档保存）：documentId=${saved.id}, ${message}`,
        );
      }
    }

    if (actor) {
      this.audit.record({
        actor,
        action: 'update',
        targetType: 'document',
        targetId: saved.id,
        targetName: saved.title,
      });
    }
    return { ...saved, content: finalContent };
  }

  /** 已发布文档只改公开/团队时，只刷三套索引可见性字段，不重跑 embedding / 抽实体 */
  private async syncVisibility(doc: DocumentEntity) {
    const vis = {
      isPublic: doc.isPublic ?? false,
      teamId: doc.teamId ?? null,
      authorId: doc.authorId ?? null,
    };
    this.logger.log(
      `同步可见性：documentId=${doc.id}, isPublic=${vis.isPublic}, teamId=${vis.teamId ?? '-'}`,
    );
    // 三套索引并发刷可见性字段；任一失败写入 outbox 后抛出，由外层统一告警
    try {
      await Promise.all([
        this.searchIndexService.updateVisibility(doc.id, vis),
        this.ragOrchestrator.updateVisibility(doc.id, vis),
        this.graphBuildService.updateVisibility(doc.id, vis),
      ]);
    } catch (error) {
      // 并发更新可能已部分成功，补偿任务会把三套一起再刷一遍（幂等）
      await this.indexOutbox.record({
        documentId: doc.id,
        target: 'visibility',
        operation: 'visibility',
        error,
      });
      throw error;
    }
  }

  /**
   * 发布文档
   * - 需审核（DOCUMENT_REQUIRE_APPROVAL，默认）：草稿 / 已发布 → 待审核，不建索引
   * - 免审：草稿 / 已发布 → 已发布，并建三条索引
   *
   * 【状态安全守卫】把已归档定为终态，在需审与免审模式下均严格拒绝重新发布，
   * 避免归档文档绕过生命周期管理直接上线。
   */
  async publish(id: string, actor?: AuthUser) {
    const doc = await this.findActive(id);
    this.assertContentEditable(doc, actor);

    if (doc.status === DocumentStatus.PendingReview) {
      throw new BadRequestException('文档审核中，请等待审核结果');
    }
    if (!canPublishFrom(doc.status)) {
      throw new BadRequestException(
        doc.status === DocumentStatus.Archived
          ? '已归档文档不允许重新发布'
          : '当前文档状态不允许发布',
      );
    }

    if (this.reviewService.isRequireApproval()) {
      // 提交审核由 submitForReview 自身记录（action=submit-review），此处不重复埋点
      return this.submitForReview(id, actor);
    }

    const result = await this.markPublishedAndIndex(doc);
    if (actor) {
      this.audit.record({
        actor,
        action: 'publish',
        targetType: 'document',
        targetId: doc.id,
        targetName: doc.title,
      });
    }
    return result;
  }

  /**
   * 提交审核：草稿 / 已发布 → 待审核
   * 来自已发布时先清索引——审核期间文档不该继续被检索到
   */
  async submitForReview(id: string, actor?: AuthUser) {
    const doc = await this.findActive(id);
    this.assertContentEditable(doc, actor);
    if (!canSubmitReview(doc.status)) {
      throw new BadRequestException('只有草稿或已发布状态的文档才能提交审核');
    }

    const beforeStatus = doc.status;
    const review = await this.reviewService.createPendingReview(
      doc.id,
      beforeStatus,
    );

    doc.status = DocumentStatus.PendingReview;
    const saved = await this.em.save(doc);

    // 原为已发布：先把索引清掉，审核通过后再重建
    const cleanup =
      beforeStatus === DocumentStatus.Published
        ? await this.cleanupIndexes(id)
        : null;

    this.logger.log(
      `文档已提交审核：documentId=${id}, reviewId=${review.id}, beforeStatus=${beforeStatus}`,
    );

    if (actor) {
      this.audit.record({
        actor,
        action: 'submit-review',
        targetType: 'document',
        targetId: saved.id,
        targetName: saved.title,
        detail: `提交审核（原状态 ${beforeStatus}）`,
      });
    }

    await this.notifyReviewersOnSubmit(saved, actor);

    return {
      id: saved.id,
      status: saved.status,
      reviewId: review.id,
      pendingApproval: true,
      indexesCleaned: cleanup,
    };
  }

  /**
   * 提审通知：优先通知范围匹配的审核员；若无任何匹配审核员，则兜底通知管理员。
   * 属于辅助提醒链路，失败只告警，不回滚提审。
   */
  private async notifyReviewersOnSubmit(
    doc: DocumentEntity,
    actor?: AuthUser,
  ): Promise<void> {
    if (!this.notifications || !this.reviewScope) return;
    try {
      const matchedMap = await this.reviewScope.findMatchedReviewerIdsForDocs([
        doc,
      ]);
      const matchedReviewers = matchedMap.get(doc.id) ?? [];
      const recipients = matchedReviewers.length
        ? matchedReviewers
        : await this.reviewScope.findActiveAdminIds(doc.authorId);

      if (!recipients.length) return;
      const isFallback = matchedReviewers.length === 0;
      const senderName = actor?.realName?.trim() || actor?.username || null;
      const title = isFallback
        ? `新待审文档（暂无匹配审核人）：《${doc.title}》`
        : `待审核文档：《${doc.title}》`;
      const content = isFallback
        ? '该文档未命中任何审核员的团队/分类审核范围，请管理员前往用户管理为对应部门负责人分配审核员角色与审核范围。'
        : '您负责的团队/分类下有新文档提交审核，请及时前往审核工作台处理。';

      await Promise.all(
        recipients.map((userId) =>
          this.notifications!.notify({
            userId,
            type: 'system',
            title,
            content,
            documentId: doc.id,
            senderId: actor?.userId ?? null,
            senderName,
          }),
        ),
      );
    } catch (err) {
      this.logger.warn(
        `提审通知发送失败（不影响提审）：documentId=${doc.id}, ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 审核权限校验（硬禁止自审 + 仅认 ROLE_REVIEWER 且必须命中团队/分类审核范围）
   */
  private async assertCanReview(
    doc: ReviewableDocRef,
    actor: AuthUser | ReviewActor,
  ): Promise<{ reviewerId: string; reviewerName: string }> {
    const authActor: AuthUser =
      'userId' in actor
        ? actor
        : {
            userId: actor.reviewerId,
            username: actor.reviewerName,
            roles: [RoleCode.REVIEWER],
            permissions: [],
            teamIds: [],
          };

    const result = this.reviewScope
      ? await this.reviewScope.canReviewDocument(doc, authActor)
      : (() => {
          if (doc.authorId != null && doc.authorId === authActor.userId) {
            return { allowed: false, reason: 'self_review' as const };
          }
          const isAllowedRole = authActor.roles?.includes(RoleCode.REVIEWER);
          return isAllowedRole
            ? { allowed: true }
            : { allowed: false, reason: 'not_reviewer' as const };
        })();

    if (!result.allowed) {
      if (result.reason === 'self_review') {
        throw new ForbiddenException('不允许审核自己提交的文档');
      }
      if (result.reason === 'out_of_scope') {
        throw new ForbiddenException('该文档不在您的审核负责范围内');
      }
      throw new ForbiddenException('当前账号没有文档审核权限');
    }

    return {
      reviewerId: authActor.userId,
      reviewerName: authActor.realName?.trim() || authActor.username,
    };
  }

  /**
   * 审核通过：待审核 → 已发布，并建三条索引
   *
   * 审核流水与文档状态在同一个 PG 事务里提交（同库，可原子）；
   * 索引构建放在事务外——ES / Neo4j 无法与 PG 共享事务，
   * 且索引失败时文档已是 Published，可用 POST /rag/reindex 重建（该接口扫的就是已发布文档）。
   */
  async approveReview(
    taskId: string,
    dto: ReviewDecisionDto = {},
    actor: AuthUser | ReviewActor,
  ) {
    const { review, doc, reviewer } = await this.em.transaction(async (tx) => {
      const pending = await this.reviewService.loadPendingReview(taskId, tx);
      const target = await tx.findOne(DocumentEntity, {
        where: { id: pending.documentId, deleted: false },
      });
      if (!target) {
        throw new NotFoundException(
          `Document ${pending.documentId} not found`,
        );
      }

      const resolvedActor = await this.assertCanReview(target, actor);
      const approved = await this.reviewService.approve(
        taskId,
        resolvedActor.reviewerId,
        resolvedActor.reviewerName,
        dto.reviewComment,
        tx,
      );

      target.status = DocumentStatus.Published;
      target.publishTime = new Date();
      const saved = await tx.save(target);
      return { review: approved, doc: saved, reviewer: resolvedActor };
    });

    const indexes = await this.buildIndexes(
      doc,
      await this.loadContent(doc.id),
    );

    this.logger.log(
      `审核通过：reviewId=${taskId}, documentId=${doc.id}, indexed=${indexes.indexed}`,
    );

    this.audit.record({
      actor: { userId: reviewer.reviewerId, username: reviewer.reviewerName },
      action: 'approve',
      targetType: 'document',
      targetId: doc.id,
      targetName: doc.title,
      detail: dto.reviewComment?.trim() || '审核通过',
    });

    return {
      id: doc.id,
      status: doc.status,
      publishTime: doc.publishTime,
      reviewId: review.id,
      ...indexes,
    };
  }

  /** 审核驳回：待审核 → 草稿，作者改稿后可再次提交（索引在提审时已清，此处无需再清） */
  async rejectReview(
    taskId: string,
    dto: ReviewDecisionDto = {},
    actor: AuthUser | ReviewActor,
  ) {
    const { review, doc, reviewer } = await this.em.transaction(async (tx) => {
      const pending = await this.reviewService.loadPendingReview(taskId, tx);
      const target = await tx.findOne(DocumentEntity, {
        where: { id: pending.documentId, deleted: false },
      });
      if (!target) {
        throw new NotFoundException(
          `Document ${pending.documentId} not found`,
        );
      }

      const resolvedActor = await this.assertCanReview(target, actor);
      const rejected = await this.reviewService.reject(
        taskId,
        dto.reviewComment ?? '',
        resolvedActor.reviewerId,
        resolvedActor.reviewerName,
        tx,
      );

      target.status = DocumentStatus.Draft;
      const saved = await tx.save(target);
      return { review: rejected, doc: saved, reviewer: resolvedActor };
    });

    this.logger.log(`审核驳回：reviewId=${taskId}, documentId=${doc.id}`);

    this.audit.record({
      actor: { userId: reviewer.reviewerId, username: reviewer.reviewerName },
      action: 'reject',
      targetType: 'document',
      targetId: doc.id,
      targetName: doc.title,
      detail: `审核驳回：${dto.reviewComment ?? ''}`,
    });

    return {
      id: doc.id,
      status: doc.status,
      reviewId: review.id,
    };
  }

  /** 撤回提审：待审核 → 草稿，同时关闭当前待审记录以便继续编辑或删除 */
  async withdrawReview(id: string, actor?: AuthUser) {
    assertNumericId(id);
    const { doc, review } = await this.em.transaction(async (tx) => {
      const target = await tx.findOne(DocumentEntity, {
        where: { id, deleted: false },
      });
      if (!target) {
        throw new NotFoundException(`Document ${id} not found`);
      }
      this.assertLifecycleManageable(target, actor);
      if (!canWithdrawReview(target.status)) {
        throw new BadRequestException('只有待审核状态的文档可以撤回提审');
      }

      const withdrawn = await this.reviewService.withdrawByDocumentId(
        target.id,
        actor,
        tx,
      );
      target.status = DocumentStatus.Draft;
      const saved = await tx.save(target);
      return { doc: saved, review: withdrawn };
    });

    this.logger.log(
      `撤回提审：documentId=${doc.id}, reviewId=${review?.id ?? 'none'}`,
    );

    if (actor) {
      const isAdminGovernance = doc.authorId !== actor.userId && isAdminUser(actor);
      this.audit.record({
        actor,
        action: 'withdraw-review',
        targetType: 'document',
        targetId: doc.id,
        targetName: doc.title,
        detail: isAdminGovernance ? '管理员合规治理撤回提审' : undefined,
      });
    }

    return {
      id: doc.id,
      status: doc.status,
      reviewId: review?.id ?? null,
    };
  }

  /** 构建审核列表/角标的可见范围过滤条件（严格职责分离：仅认 ROLE_REVIEWER 并按团队/分类展开，待办排除自建文档） */
  private async resolveReviewScopeFilter(
    user?: AuthUser,
    excludeSelf = true,
  ): Promise<ReviewTaskScopeFilter | undefined> {
    if (!user) return undefined;
    if (!user.roles?.includes(RoleCode.REVIEWER) || !this.reviewScope) {
      return { teamIds: [], categoryIds: [] };
    }
    const expanded = await this.reviewScope.expandUserScope(user.userId);
    return {
      teamIds: expanded.teamIds,
      categoryIds: expanded.categoryIds,
      excludeAuthorId: excludeSelf ? user.userId : undefined,
    };
  }

  /** 待审核数量（工作台角标，按当前审核员范围过滤） */
  async getPendingReviewCount(user?: AuthUser): Promise<number> {
    const scopeFilter = await this.resolveReviewScopeFilter(user, true);
    return this.reviewService.getPendingCount(scopeFilter);
  }

  /** 审核任务列表：关联补齐文档标题、作者、分类、团队、状态与自审标记（防 N+1） */
  async listReviewTasks(query: QueryReviewTasksDto, user?: AuthUser) {
    const isPendingQuery = !query.status || query.status === 'pending';
    const scopeFilter = await this.resolveReviewScopeFilter(
      user,
      isPendingQuery,
    );
    const page = await this.reviewService.listTasks(query, scopeFilter);
    if (!page.items.length) return page;

    const documentIds = [...new Set(page.items.map((item) => item.documentId))];
    const docs = await this.em.find(DocumentEntity, {
      where: { id: In(documentIds) },
    });
    const docMap = new Map(docs.map((d) => [d.id, d]));

    const [authorNames, categoryNames, teamNames] = await Promise.all([
      this.authorNamesByIds(docs.map((d) => d.authorId)),
      this.categories.namesByIds(docs.map((d) => d.categoryId)),
      this.teamNamesByIds(docs.map((d) => d.teamId)),
    ]);

    return {
      ...page,
      items: page.items.map((item) => {
        const doc = docMap.get(item.documentId);
        const isDeleted = !doc || Boolean(doc.deleted);
        return {
          ...item,
          documentTitle: doc?.title ?? null,
          authorId: doc?.authorId ?? null,
          authorName: doc?.authorId
            ? (authorNames.get(doc.authorId) ?? null)
            : null,
          categoryName: doc?.categoryId
            ? (categoryNames.get(doc.categoryId) ?? null)
            : null,
          teamId: doc?.teamId ?? null,
          teamName: doc?.teamId ? (teamNames.get(doc.teamId) ?? null) : null,
          documentStatus: doc?.status ?? null,
          documentDeleted: isDeleted,
          isSelfAuthored: Boolean(
            user && doc?.authorId && doc.authorId === user.userId,
          ),
          unassigned: false,
        };
      }),
    };
  }

  /** 当前待审任务（复用文档正文读取权限校验，防止越权窥探审核动态） */
  async getCurrentReview(id: string, actor?: AuthUser) {
    const doc = await this.findActive(id);
    if (actor && !canReadDocumentContent(doc, actor)) {
      throw new ForbiddenException('无权查看该文档');
    }
    return this.reviewService.getCurrentReview(id);
  }

  /** 文档全部审核记录（复用文档正文读取权限校验） */
  async getReviewHistory(id: string, actor?: AuthUser) {
    const doc = await this.findActive(id);
    if (actor && !canReadDocumentContent(doc, actor)) {
      throw new ForbiddenException('无权查看该文档');
    }
    return this.reviewService.getReviewHistory(id);
  }

  /** 归档：已发布 → 已归档（终态），清索引但保留正文（作者或管理员生命周期治理） */
  async archive(id: string, actor?: AuthUser) {
    const doc = await this.findActive(id);
    this.assertLifecycleManageable(doc, actor);
    if (!canArchive(doc.status)) {
      throw new BadRequestException('只有已发布文档可以归档');
    }

    doc.status = DocumentStatus.Archived;
    if (actor?.userId) doc.updateBy = actor.userId;
    const saved = await this.em.save(doc);
    const cleanup = await this.cleanupIndexes(id);

    this.logger.log(`文档已归档：documentId=${id}`);

    if (actor) {
      const isAdminGovernance = doc.authorId !== actor.userId && isAdminUser(actor);
      this.audit.record({
        actor,
        action: 'archive',
        targetType: 'document',
        targetId: saved.id,
        targetName: saved.title,
        detail: isAdminGovernance ? '管理员合规治理归档' : undefined,
      });
    }
    return { id: saved.id, status: saved.status, ...cleanup };
  }

  /** 下架编辑：已发布 → 草稿，清索引后可改内容再重新提审 / 发布（作者或管理员合规下架） */
  async saveAsDraft(id: string, actor?: AuthUser) {
    const doc = await this.findActive(id);
    this.assertLifecycleManageable(doc, actor);
    if (!canSaveAsDraft(doc.status)) {
      throw new BadRequestException('只有已发布文档可以保存为草稿');
    }

    doc.status = DocumentStatus.Draft;
    if (actor?.userId) doc.updateBy = actor.userId;
    const saved = await this.em.save(doc);
    const cleanup = await this.cleanupIndexes(id);

    this.logger.log(`文档已保存为草稿：documentId=${id}`);

    if (actor) {
      const isAdminGovernance = doc.authorId !== actor.userId && isAdminUser(actor);
      this.audit.record({
        actor,
        action: 'save-draft',
        targetType: 'document',
        targetId: saved.id,
        targetName: saved.title,
        detail: isAdminGovernance ? '管理员合规治理下架回草稿' : '下架回草稿',
      });
    }

    return { id: saved.id, status: saved.status, ...cleanup };
  }

  /**
   * 管理员转移文档归属（离职交接 / 合规治理）：
   * - 仅 ROLE_ADMIN 可调用，不返回正文内容，严格隔离私有正文；
   * - 若文档处于已发布状态，自动同步三套索引的 authorId 可见性字段；
   * - 全程写入审计日志（action='transfer'）。
   */
  async transferOwnership(
    id: string,
    dto: TransferDocumentDto,
    actor: AuthUser,
  ) {
    if (!isAdminUser(actor)) {
      throw new ForbiddenException('仅系统管理员可转移文档归属');
    }
    const doc = await this.findActive(id);
    const targetUser = await this.em.findOne(UserEntity, {
      where: { id: dto.targetAuthorId, deleted: false },
      select: { id: true, username: true, realName: true, status: true },
    });
    if (!targetUser) {
      throw new NotFoundException('目标用户不存在');
    }
    if (targetUser.status !== 1) {
      throw new BadRequestException('目标用户已禁用，无法接收文档归属');
    }
    if (doc.authorId === targetUser.id) {
      throw new BadRequestException('文档当前已归属该用户，无需重复转移');
    }

    const previousAuthorId = doc.authorId ?? null;
    const previousNames = previousAuthorId
      ? await this.authorNamesByIds([previousAuthorId])
      : new Map<string, string>();
    const previousAuthorName = previousAuthorId
      ? (previousNames.get(previousAuthorId) ?? previousAuthorId)
      : '无';
    const targetAuthorName = targetUser.realName?.trim() || targetUser.username;

    doc.authorId = targetUser.id;
    doc.updateBy = actor.userId;
    const saved = await this.em.save(doc);

    if (saved.status === DocumentStatus.Published) {
      try {
        await this.syncVisibility(saved);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `转移归属后可见性同步失败（已写入 outbox）：documentId=${saved.id}, ${message}`,
        );
      }
    }

    const reasonText = dto.reason?.trim();
    this.audit.record({
      actor,
      action: 'transfer',
      targetType: 'document',
      targetId: saved.id,
      targetName: saved.title,
      detail: `转移归属：${previousAuthorName} → ${targetAuthorName}${reasonText ? `（${reasonText}）` : ''}`,
    });

    return {
      id: saved.id,
      title: saved.title,
      previousAuthorId,
      authorId: saved.authorId,
      authorName: targetAuthorName,
      status: saved.status,
    };
  }

  /** 置为已发布并建索引（publish 的免审路径） */
  private async markPublishedAndIndex(doc: DocumentEntity) {
    if (doc.status !== DocumentStatus.Published) {
      doc.status = DocumentStatus.Published;
      if (!doc.publishTime) doc.publishTime = new Date();
      await this.em.save(doc);
    }

    const indexes = await this.buildIndexes(
      doc,
      await this.loadContent(doc.id),
    );

    return {
      id: doc.id,
      status: doc.status,
      publishTime: doc.publishTime,
      ...indexes,
    };
  }

  /**
   * 建三条索引：RAG 向量块 + 文档级搜索 + KG 图谱
   *
   * 阶段一为**同步执行**：RAG 索引失败直接上抛，客户端可重试（管线幂等：先删旧块再覆盖写）。
   *
   * 降级：ES 不可用或未配置 Embedding Key 时，仍完成发布但 `indexed=false`，
   * 不让基础设施故障阻断发布动作。三条链路可用性**分开判定**——
   * 没配 Embedding Key 时文档搜索仍可用，只有语义检索降级。
   */
  private async buildIndexes(
    doc: DocumentEntity,
    content: string,
    options?: { kgMode?: 'full' | 'metadata' },
  ): Promise<IndexBuildResult> {
    const pipelineDoc = this.toPipelineDocument(doc, content);

    let chunks = 0;
    let indexed = false;
    let ragError: unknown = null;
    if (this.ragOrchestrator.isAvailable()) {
      try {
        const result = await this.ragOrchestrator.indexDocument(pipelineDoc);
        chunks = result.chunks;
        indexed = true;
      } catch (error) {
        // RAG 索引是发布主链路，先落 outbox 留待后台补齐，但不阻断全文检索与 KG 建图入队，
        // 旁路完成后再上抛给调用方。
        await this.indexOutbox.record({
          documentId: doc.id,
          target: 'rag',
          operation: 'upsert',
          error,
        });
        ragError = error;
      }
    } else {
      this.logger.warn(
        `RAG 索引链路不可用，已发布但未建向量索引：documentId=${doc.id}（检查 ELASTICSEARCH_ENABLED / EMBEDDING_API_KEY）`,
      );
    }

    const searchIndexed = await this.indexForSearch(pipelineDoc);

    // KG 建图走异步队列：单块 LLM 抽取实测 19~57s（见 kg/extraction-e2e.spec.ts），
    // 同步会撞网关超时；仅改非正文元数据时原地刷 Neo4j 文档节点，避免重复抽取实体。
    const kgQueued =
      options?.kgMode === 'metadata'
        ? await this.syncKgMetadata(doc)
        : (await this.safeEnqueueKgBuild(doc.id)) != null;

    if (ragError) {
      throw ragError;
    }

    return {
      indexed,
      chunks,
      searchIndexed,
      kgQueued,
    };
  }

  /**
   * 清理三条索引（ES 向量块 / 文档搜索 / KG 图谱）
   *
   * 跨系统无事务：任一侧失败只记日志，不阻断状态流转；
   * 返回值把清理结果交给调用方，便于接口层暴露给客户端判断是否要人工兜底。
   */
  private async cleanupIndexes(id: string): Promise<IndexCleanupResult> {
    let vectorsCleaned = false;
    try {
      await this.ragOrchestrator.deleteDocument(id);
      vectorsCleaned = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `清理 ES 向量块失败（检索侧会兜底过滤，已写入 outbox）：documentId=${id}, ${message}`,
      );
      await this.indexOutbox.record({
        documentId: id,
        target: 'rag',
        operation: 'delete',
        error: err,
      });
    }

    let searchCleaned = false;
    try {
      await this.searchIndexService.deleteDocument(id);
      searchCleaned = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `清理文档搜索索引失败（检索侧会兜底过滤，已写入 outbox）：documentId=${id}, ${message}`,
      );
      await this.indexOutbox.record({
        documentId: id,
        target: 'search',
        operation: 'delete',
        error: err,
      });
    }

    let kgDeleteQueued = false;
    if (this.kgBuildPublisher.isAvailable()) {
      try {
        kgDeleteQueued =
          (await this.kgBuildPublisher.enqueueDeleteByDocIds([id])) != null;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `KG 清理任务入队失败（已写入 outbox）：documentId=${id}, ${message}`,
        );
        await this.indexOutbox.record({
          documentId: id,
          target: 'kg',
          operation: 'delete',
          error: err,
        });
      }
    } else if (this.kgBuildPublisher.isEnabled?.() === true) {
      this.logger.warn(
        `KG 清理队列暂不可用（已写入 outbox 待重试）：documentId=${id}`,
      );
      await this.indexOutbox.record({
        documentId: id,
        target: 'kg',
        operation: 'delete',
        error: new Error('KG 建图队列不可用'),
      });
    }

    return { vectorsCleaned, searchCleaned, kgDeleteQueued };
  }

  /**
   * 仅变更非正文元数据（标题 / 摘要 / 标签 / 分类）时原地更新 Neo4j 文档节点，
   * 避免重新触发全篇 LLM 实体抽取；节点不存在时回退入队建图，异常写入 outbox。
   */
  private async syncKgMetadata(doc: DocumentEntity): Promise<boolean> {
    if (!this.graphBuildService.isAvailable?.()) {
      if (this.graphBuildService.isEnabled?.() === true) {
        this.logger.warn(
          `Neo4j 不可用，KG 元数据同步写入 outbox 待重试：documentId=${doc.id}`,
        );
        await this.indexOutbox.record({
          documentId: doc.id,
          target: 'kg',
          operation: 'metadata',
          error: new Error('Neo4j 不可用'),
        });
      }
      return false;
    }
    try {
      const updated = await this.graphBuildService.updateDocumentMetadata(doc);
      if (updated) return true;
      return (await this.safeEnqueueKgBuild(doc.id)) != null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `KG 元数据原地更新失败（已写入 outbox 待重试）：documentId=${doc.id}, ${message}`,
      );
      await this.indexOutbox.record({
        documentId: doc.id,
        target: 'kg',
        operation: 'metadata',
        error: err,
      });
      return false;
    }
  }

  /** 投递 KG 建图任务；Redis 配置启用但暂不可用或入队抛错时落 outbox 待补偿 */
  private async safeEnqueueKgBuild(id: string): Promise<string | null> {
    if (!this.kgBuildPublisher.isAvailable()) {
      if (this.kgBuildPublisher.isEnabled?.() === true) {
        this.logger.warn(
          `KG 建图队列暂不可用（已写入 outbox 待重试）：documentId=${id}`,
        );
        await this.indexOutbox.record({
          documentId: id,
          target: 'kg',
          operation: 'upsert',
          error: new Error('KG 建图队列不可用'),
        });
      } else {
        this.logger.warn(
          `KG 建图队列不可用，已发布但未排队建图：documentId=${id}（可稍后 POST /kg/build 补偿）`,
        );
      }
      return null;
    }
    try {
      return await this.kgBuildPublisher.enqueueBuildByDocIds([id]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `KG 建图任务入队失败（已写入 outbox 待重试）：documentId=${id}, ${message}`,
      );
      await this.indexOutbox.record({
        documentId: id,
        target: 'kg',
        operation: 'upsert',
        error: err,
      });
      return null;
    }
  }

  /**
   * 写文档级搜索索引（ES kh_document）。
   * 失败不阻断发布——ES 与 PG 无法共享事务，索引没写上去还有 `POST /rag/reindex` 兜底。
   */
  private async indexForSearch(
    pipelineDoc: PipelineDocument,
  ): Promise<boolean> {
    if (!this.searchIndexService.isAvailable()) {
      this.logger.warn(
        `搜索索引链路不可用，已发布但未建文档索引：documentId=${pipelineDoc.id}`,
      );
      return false;
    }
    try {
      await this.searchIndexService.indexDocument(pipelineDoc);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `文档搜索索引写入失败（已写入 outbox 待重试）：documentId=${pipelineDoc.id}, ${message}`,
      );
      await this.indexOutbox.record({
        documentId: pipelineDoc.id,
        target: 'search',
        operation: 'upsert',
        error: err,
      });
      return false;
    }
  }

  /** 取未删除文档；不存在时抛 404 */
  private async findActive(id: string): Promise<DocumentEntity> {
    assertNumericId(id);
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    return doc;
  }

  /** Postgres 元数据 + 正文 → RAG 管线统一结构 */
  toPipelineDocument(doc: DocumentEntity, content: string): PipelineDocument {
    return {
      id: doc.id,
      title: doc.title,
      content,
      summary: doc.summary,
      categoryId: doc.categoryId,
      authorId: doc.authorId,
      teamId: doc.teamId,
      status: doc.status,
      tags: doc.tags,
      isPublic: doc.isPublic,
      publishTime: doc.publishTime,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      viewCount: doc.viewCount,
      likeCount: doc.likeCount,
      commentCount: doc.commentCount,
    };
  }

  /**
   * 按 ID 批量加载「待索引文档」（PG 元数据 + 正文，单库两表直查）
   *
   * 供重建队列的 Worker 使用。Orchestrator 仅接收已组装好的 `PipelineDocument`，
   * 数据加载职责内聚在调用方服务内，保持「编排器不耦合数据源」的职责边界。
   *
   * 不存在的文档跳过并记日志，不中断整批。
   */
  async loadForIndex(ids: string[]): Promise<PipelineDocument[]> {
    const result: PipelineDocument[] = [];
    for (const id of ids) {
      const doc = await this.em.findOne(DocumentEntity, {
        where: { id, deleted: false },
      });
      if (!doc) {
        this.logger.warn(`重建跳过：文档不存在或已删除 documentId=${id}`);
        continue;
      }
      result.push(this.toPipelineDocument(doc, await this.loadContent(id)));
    }
    return result;
  }

  /**
   * 查询全部「已发布且未删除」的文档 ID
   *
   * 用于重建入口在未显式指定 ID 时的**全量重索引**
   * —— 典型场景：换 embedding 模型后，旧向量与新查询不在同一向量空间，必须全量重建。
   */
  async findPublishedIds(): Promise<string[]> {
    const rows = await this.em.find(DocumentEntity, {
      where: { deleted: false, status: DocumentStatus.Published },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /**
   * 软删除文档
   * kh_document 与 kh_document_content 两侧都将 deleted 置为 true（不物理删正文）
   *
   * 待审核文档禁止直接删除（需先撤回提审再删，避免残留孤儿审核任务）；
   * 仅已发布文档需要清索引——草稿 / 已归档本来就不在索引里，
   * 无条件投递清理消息只会给 ES 和 Neo4j 增加无谓的写放大。
   */
  async remove(id: string, actor?: AuthUser) {
    assertNumericId(id);
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    this.assertLifecycleManageable(doc, actor);
    if (!canDeleteDocument(doc.status)) {
      throw new BadRequestException('文档正在审核中，请先撤回提审后再删除');
    }

    doc.deleted = true;
    if (actor?.userId) doc.updateBy = actor.userId;
    await this.em.save(doc);
    // update 不走生命周期钩子，手动带 updatedAt
    await this.em.update(
      DocumentContentEntity,
      { documentId: id },
      { deleted: true, updatedAt: new Date() },
    );

    const cleanup =
      doc.status === DocumentStatus.Published
        ? await this.cleanupIndexes(id)
        : {
            vectorsCleaned: false,
            searchCleaned: false,
            kgDeleteQueued: false,
          };

    if (actor) {
      const isAdminGovernance = doc.authorId !== actor.userId && isAdminUser(actor);
      this.audit.record({
        actor,
        action: 'delete',
        targetType: 'document',
        targetId: id,
        targetName: doc.title,
        detail: isAdminGovernance ? '管理员合规治理删除' : undefined,
      });
    }
    return { id, deleted: true, ...cleanup };
  }

  /**
   * 从正文截取预览摘要
   * 压缩连续空白后截断到 maxLen，超出则追加省略号
   */
  private buildContentSummary(content: string, maxLen = 200): string {
    const trimmed = content.trim().replace(/\s+/g, ' ');
    return trimmed.length <= maxLen
      ? trimmed
      : `${trimmed.slice(0, maxLen)}...`;
  }

  /**
   * 统计正文字数（中英混合）
   * - 中日韩汉字：每个字符计 1 字
   * - 英文等拉丁文本：按空白分词，每个单词计 1 字
   */
  private countWords(content: string): number {
    const trimmed = content.trim();
    if (!trimmed) return 0;

    // 匹配所有 CJK 统一汉字（U+4E00–U+9FFF），每个汉字算 1
    const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) ?? []).length;

    // 去掉汉字后，剩余按空白切分为英文单词再计数
    const latin = trimmed
      .replace(/[\u4e00-\u9fff]/g, ' ') // 汉字替换为空格，避免与英文粘连
      .trim()
      .split(/\s+/) // 按连续空白分词
      .filter(Boolean).length; // 去掉空串

    return cjk + latin;
  }
}
