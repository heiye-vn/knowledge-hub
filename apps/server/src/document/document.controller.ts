import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Put,
  Delete,
  Query,
} from '@nestjs/common';
import { DocumentService } from './document.service.js';
import { CreateDocumentDto } from './dto/create-document.dto.js';
import { UpdateDocumentDto } from './dto/update-document.dto.js';
import { QueryDocumentDto } from './dto/query-document.dto.js';
import { TransferDocumentDto } from './dto/transfer-document.dto.js';
import { ViewTrendQueryDto } from './dto/stats.dto.js';
import {
  QueryReviewTasksDto,
  ReviewDecisionDto,
} from './dto/review.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { DocumentSocialService } from './document-social.service.js';

/**
 * 文档接口
 *
 * 鉴权约定（feat-v10 起，SoD 职责分离重构）：全接口需登录（全局 JwtAuthGuard）；
 * 业务操作按权限码控制（`@RequirePermission`，管理员由 PermissionsGuard 短路）；
 * 审核工作台严格收紧为 `@Roles(RoleCode.REVIEWER)`（剥离 ROLE_ADMIN 默认审核权，
 * 配合 review-scope 负责团队/分类且硬禁止自审）；离职交接转移归属接口为 `@Roles(RoleCode.ADMIN)`。
 */
@Controller('documents')
export class DocumentController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly social: DocumentSocialService,
  ) {}

  /** 创建文档 */
  @Post()
  @RequirePermission('document:create')
  create(@Body() dto: CreateDocumentDto, @CurrentUser() user: AuthUser) {
    return this.documentService.create(dto, undefined, user);
  }

  // -------------------------------------------------------------------------
  // 审核工作台
  // ⚠️ 必须注册在 @Get(':id') 之前，否则会被 :id 路由吃掉（Nest 按声明顺序匹配）
  // -------------------------------------------------------------------------

  /** 审核任务列表（仅 ROLE_REVIEWER；默认待办；status=pending|approved|rejected） */
  @Get('reviews/tasks')
  @Roles(RoleCode.REVIEWER)
  listReviewTasks(
    @Query() query: QueryReviewTasksDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.documentService.listReviewTasks(query, user);
  }

  /** 待审核数量（仅 ROLE_REVIEWER；工作台角标） */
  @Get('reviews/tasks/pending-count')
  @Roles(RoleCode.REVIEWER)
  pendingReviewCount(@CurrentUser() user: AuthUser) {
    return this.documentService.getPendingReviewCount(user);
  }

  /** 审核通过（仅 ROLE_REVIEWER）：文档转已发布并建三条索引（审核人取自登录态） */
  @Post('reviews/tasks/:taskId/approve')
  @Roles(RoleCode.REVIEWER)
  approveReview(
    @Param('taskId') taskId: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.documentService.approveReview(taskId, dto, user);
  }

  /** 审核驳回（仅 ROLE_REVIEWER）：文档回草稿，作者改稿后可再次提交（reviewComment 必填） */
  @Post('reviews/tasks/:taskId/reject')
  @Roles(RoleCode.REVIEWER)
  rejectReview(
    @Param('taskId') taskId: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.documentService.rejectReview(taskId, dto, user);
  }

  /** 分页查询文档列表（仅元数据，按用户权限过滤可见性） */
  @Get()
  @RequirePermission('document:list')
  findAll(@Query() query: QueryDocumentDto, @CurrentUser() user: AuthUser) {
    return this.documentService.findAll(query, user);
  }

  /** 分类占比统计（首页环形图；只统计当前用户可见文档，未分类 categoryId 为 null） */
  @Get('stats/categories')
  @RequirePermission('document:list')
  statsByCategory(@CurrentUser() user: AuthUser) {
    return this.documentService.statsByCategory(user);
  }

  /** 访问趋势（首页折线图；按日聚合浏览量，缺失日期补 0，默认近 7 天） */
  @Get('stats/views')
  @RequirePermission('document:list')
  viewTrend(@Query() query: ViewTrendQueryDto) {
    return this.documentService.viewTrend(query.days ?? 7);
  }

  /** 可见范围内全库概览（首页统计卡：文档数 / 浏览 / 点赞 / 评论） */
  @Get('stats/overview')
  @RequirePermission('document:list')
  statsOverview(@CurrentUser() user: AuthUser) {
    return this.documentService.statsOverview(user);
  }

  /** 查询文档详情（含正文，校验读取权限；附带当前用户的点赞 / 收藏状态） */
  @Get(':id')
  @RequirePermission('document:list')
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const doc = await this.documentService.findOne(id, true, user);
    const flags = await this.social.flags(id, user.userId);
    // 浏览埋点：fire-and-forget，不阻塞、不影响读接口（recordView 内部已兜错）
    void this.documentService.recordView(id, user.userId);
    return { ...doc, ...flags };
  }

  /** 更新文档（待审核中不可改正文/标题；不允许改状态，状态走专用接口） */
  @Patch(':id')
  @RequirePermission('document:edit')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateDocumentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.documentService.update(id, dto, user);
  }

  /**
   * 发布文档并触发索引（分块 → 嵌入 → 写入 ES kh_chunk）
   *
   * DOCUMENT_REQUIRE_APPROVAL=true（默认）时本接口等价「提交审核」：
   * 文档转为待审核（3）且不建索引，需由审核员 approve 后才进索引。
   * 设为 false 时免审直发，立即建三条索引。
   *
   * 注意：仅本接口会触发索引；直接 PATCH status 会被拒绝（不允许改状态）。
   * 管线幂等，重复发布会先清旧块再覆盖写。
   */
  @Put(':id/publish')
  @RequirePermission('document:edit')
  publish(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.publish(id, user);
  }

  /** 提交审核：草稿 / 已发布 → 待审核（原为已发布会先清索引） */
  @Post(':id/reviews/submit')
  @RequirePermission('document:edit')
  submitReview(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.submitForReview(id, user);
  }

  /** 撤回提审：待审核 → 草稿（关闭当前待审任务，作者可继续编辑或删除） */
  @Post(':id/reviews/withdraw')
  @RequirePermission('document:edit')
  withdrawReview(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.withdrawReview(id, user);
  }

  /** 查询文档切块列表（按 chunk_index 升序，排除向量字段，校验文档读取权限） */
  @Get(':id/chunks')
  @RequirePermission('document:list')
  listChunks(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.listChunks(id, user);
  }

  /** 当前待审任务（无则 null） */
  @Get(':id/reviews/current')
  @RequirePermission('document:list')
  getCurrentReview(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.getCurrentReview(id, user);
  }

  /** 该文档全部审核记录（含已通过 / 已驳回），按提交时间倒序 */
  @Get(':id/reviews/history')
  @RequirePermission('document:list')
  getReviewHistory(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.getReviewHistory(id, user);
  }

  /** 归档：已发布 → 已归档（终态），清索引但保留正文 */
  @Put(':id/archive')
  @RequirePermission('document:edit')
  archive(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.archive(id, user);
  }

  /** 下架编辑：已发布 → 草稿，清索引后可改内容再重新发布 / 提审 */
  @Put(':id/save-draft')
  @RequirePermission('document:edit')
  saveAsDraft(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.saveAsDraft(id, user);
  }

  /** 管理员转移文档归属（离职交接 / 合规治理，不暴露正文；已发布文档自动同步三套索引可见性） */
  @Post(':id/transfer')
  @Roles(RoleCode.ADMIN)
  transferOwnership(
    @Param('id') id: string,
    @Body() dto: TransferDocumentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.documentService.transferOwnership(id, dto, user);
  }

  /** 软删除文档（已发布的同时清索引，其余状态本就不在索引里） */
  @Delete(':id')
  @RequirePermission('document:delete')
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.remove(id, user);
  }
}

