import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { GraphBuildService } from './graph-build.service.js';
import { KgBuildPublisher } from './kg-build.publisher.js';
import {
  GraphCoverageDto,
  GraphEntitiesDto,
  GraphEntityDetailDto,
  GraphNeighborsDto,
  GraphOverviewDto,
  GraphQueryDto,
  GraphSearchDto,
  GraphSubgraphDto,
} from './dto/graph-query.dto.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { RoleCode } from '../common/constants/roles.js';
import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { accessFromUser } from '../document/document-access.js';

/** 手动建图 / 删图请求体 */
export class KgBuildDto {
  /**
   * 待建图文档 ID 列表；
   * 省略 = 全量重建所有已发布文档（换模型 / 修 bug 后的标准操作）
   */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  documentIds?: string[];
}

/**
 * KG 知识图谱接口
 *
 * 提供图谱构建触发、图谱拓扑查询与全景图谱接口（供前端力导向图呈现）。
 * 触发时机：publish 自动投递单篇建图；此处提供手动批量与全量重建入口。
 */
@Controller('kg')
export class KgController {
  constructor(
    private readonly graphBuildService: GraphBuildService,
    private readonly kgBuildPublisher: KgBuildPublisher,
  ) {}

  /** 手动触发建图：传 documentIds 建指定文档，省略则全量重建已发布文档 */
  @Post('build')
  @Roles(RoleCode.ADMIN)
  async build(@Body() dto: KgBuildDto) {
    if (!this.kgBuildPublisher.isAvailable()) {
      throw new ServiceUnavailableException(
        'KG 建图队列不可用（检查 REDIS_ENABLED 与 Redis 是否已启动）',
      );
    }
    if (!this.graphBuildService.isAvailable()) {
      throw new ServiceUnavailableException(
        'Neo4j 不可用（检查 NEO4J_ENABLED 与容器状态）',
      );
    }

    const taskId =
      dto.documentIds && dto.documentIds.length
        ? await this.kgBuildPublisher.enqueueBuildByDocIds(dto.documentIds)
        : await this.kgBuildPublisher.enqueueBuildAll();

    if (!taskId) {
      throw new ServiceUnavailableException('KG 建图任务入队失败');
    }
    return {
      taskId,
      queued: dto.documentIds?.length ?? 'all',
    };
  }

  /** 手动清理某篇文档的图谱（删除链路会自动触发，此处用于纠错） */
  @Delete('documents/:id')
  @Roles(RoleCode.ADMIN)
  async removeGraph(@Param('id') id: string) {
    if (!this.graphBuildService.isAvailable()) {
      throw new ServiceUnavailableException('Neo4j 不可用');
    }
    await this.graphBuildService.deleteForDocument(id);
    return { id, deleted: true };
  }

  /** 管理员清理 Neo4j 孤儿节点（对照 PostgreSQL 清除已删除/非已发布文档残留及悬空实体） */
  @Post('sync-orphans')
  @Roles(RoleCode.ADMIN)
  async syncOrphans() {
    if (!this.graphBuildService.isAvailable()) {
      throw new ServiceUnavailableException(
        'Neo4j 不可用（检查 NEO4J_ENABLED 与容器状态）',
      );
    }
    return this.graphBuildService.syncOrphans();
  }

  /** 全景图谱数据：默认返回核心实体关系骨架，支持范围切片、单篇钻取与文档图层开关 */
  @Get('overview')
  @RequirePermission('search')
  async overview(@Query() dto: GraphOverviewDto, @CurrentUser() user: AuthUser) {
    return this.graphBuildService.getOverview(
      {
        scope: dto.scope,
        categoryId: dto.categoryId,
        documentId: dto.documentId,
        keyword: dto.keyword,
        entityType: dto.entityType,
        from: dto.from,
        to: dto.to,
        includeDocuments: dto.includeDocuments,
        entityLimit: dto.entityLimit,
        docLimit: dto.docLimit,
      },
      accessFromUser(user, 'retrieve'),
    );
  }

  /** 实体详情与原文溯源：返回实体元数据、关联关系及经 retrieve 权限过滤的来源文档与分块片段 */
  @Get('entity-detail')
  @RequirePermission('search')
  async entityDetail(
    @Query() dto: GraphEntityDetailDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graphBuildService.getEntityDetail(
      {
        name: dto.name,
        scope: dto.scope,
        categoryId: dto.categoryId,
        documentId: dto.documentId,
        chunkLimit: dto.chunkLimit,
        relationLimit: dto.relationLimit,
      },
      accessFromUser(user, 'retrieve'),
    );
  }

  /** 实体 1~2 跳邻居子图展开：供前端画布按需展开与子图聚焦 */
  @Get('subgraph')
  @RequirePermission('search')
  async subgraph(
    @Query() dto: GraphSubgraphDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.graphBuildService.expandEntitySubgraph(
      {
        name: dto.name,
        hops: dto.hops,
        limit: dto.limit,
        scope: dto.scope,
        categoryId: dto.categoryId,
        documentId: dto.documentId,
      },
      accessFromUser(user, 'retrieve'),
    );
  }

  /** 入图覆盖率：统计当前用户权限与视图切片下「已入图 / 已发布」文档比例（管理员附带孤儿计数） */
  @Get('coverage')
  @RequirePermission('search')
  async coverage(
    @Query() dto: GraphCoverageDto,
    @CurrentUser() user: AuthUser,
  ) {
    const isAdmin = Boolean(user.roles?.includes(RoleCode.ADMIN));
    return this.graphBuildService.getCoverage(
      {
        scope: dto.scope,
        categoryId: dto.categoryId,
      },
      accessFromUser(user, 'retrieve'),
      isAdmin,
    );
  }

  /** 图规模统计：文档 / 块 / 实体 / 关系 数量 */
  @Get('stats')
  @RequirePermission('search')
  async stats(@CurrentUser() user: AuthUser) {
    return this.graphBuildService.getStats(accessFromUser(user, 'retrieve'));
  }

  /** 实体检索：按关键词过滤，按被提及次数倒序 */
  @Get('entities')
  @RequirePermission('search')
  async entities(@Query() dto: GraphEntitiesDto, @CurrentUser() user: AuthUser) {
    return this.graphBuildService.listEntities(dto.keyword ?? '', dto.limit ?? 20, accessFromUser(user, 'retrieve'));
  }

  /** 邻居查询：某实体的全部关联实体与关系语义 */
  @Get('neighbors')
  @RequirePermission('search')
  async neighbors(@Query() dto: GraphNeighborsDto, @CurrentUser() user: AuthUser) {
    return this.graphBuildService.getNeighbors(dto.name, dto.limit ?? 20, accessFromUser(user, 'retrieve'));
  }

  /**
   * 图谱关键词检索（feat-v10）：跨文档 / 块 / 实体三类节点，
   * 六种属性（name/title/heading/description/summary/content）包含匹配。
   * `entities` 只搜实体名，这里是前端「图谱检索」页的主查询。
   */
  @Get('search')
  @RequirePermission('search')
  async search(@Query() dto: GraphSearchDto, @CurrentUser() user: AuthUser) {
    return this.graphBuildService.searchGraph(dto.keyword, dto.limit ?? 50, accessFromUser(user, 'retrieve'));
  }

  /** 图谱可视化：实体节点全量列表（type 可选过滤，按提及次数倒序） */
  @Get('nodes')
  @RequirePermission('search')
  async nodes(@Query() dto: GraphQueryDto, @CurrentUser() user: AuthUser) {
    return this.graphBuildService.listNodes(dto.type, dto.limit ?? 200, accessFromUser(user, 'retrieve'));
  }

  /** 图谱可视化：实体间 RELATED_TO 边全量列表（按权重倒序） */
  @Get('edges')
  @RequirePermission('search')
  async edges(@Query() dto: GraphQueryDto, @CurrentUser() user: AuthUser) {
    return this.graphBuildService.listEdges(dto.limit ?? 500, accessFromUser(user, 'retrieve'));
  }
}
