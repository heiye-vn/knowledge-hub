import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In, type SelectQueryBuilder } from 'typeorm';
import { nextSnowflakeId } from '../common/snowflake-id.js';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { DocumentEntity } from '../document/entities/document.entity.js';
import { AuditLogEntity } from './audit-log.entity.js';
import {
  formatUserAgentSummary,
  getAuditRequestContext,
  normalizeClientIp,
  normalizeUserAgent,
} from './audit-request-context.js';
import type {
  ExportAuditLogDto,
  FilterAuditLogDto,
  PageAuditLogDto,
} from './dto/query-audit-log.dto.js';

/** 单次导出最大记录数，防止全表导出撑爆内存 */
export const AUDIT_EXPORT_MAX_ROWS = 5000;

const ACTION_LABELS: Record<string, string> = {
  create: '创建文档',
  update: '更新文档',
  delete: '删除文档',
  publish: '发布文档',
  'submit-review': '提交审核',
  'withdraw-review': '撤回提审',
  'save-draft': '下架回草稿',
  transfer: '转移文档归属',
  archive: '归档文档',
  approve: '审核通过',
  reject: '审核驳回',
  admin_view_private: '特权查阅私有文档',
};

/** 对外返回的操作记录（前端首页「近期操作记录」与管理员「审计日志」共用） */
export interface AuditLogView {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  targetName: string | null;
  detail: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  /** 相关文档当前是否仍存在（软删的文档不该给可点链接，否则点进去 404） */
  targetExists: boolean;
}

/** 分页审计日志返回结构 */
export interface AuditLogPageResult {
  items: AuditLogView[];
  total: number;
  page: number;
  pageSize: number;
}

/** 审计日志 CSV 导出结果 */
export interface AuditLogExportResult {
  csv: string;
  count: number;
  truncated: boolean;
  filename: string;
}

function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw);
  // 防止 Excel / WPS CSV 公式注入
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function formatExportTime(date: Date): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildExportFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `audit-logs-${stamp}.csv`;
}

/**
 * 审计日志
 *
 * - `record` 是 fire-and-forget：写入失败记录 warn 告警，绝不静默吞错或阻断业务主流程；
 * - 写入时自动从 AsyncLocalStorage 捕获客户端 IP 与 User-Agent；
 * - `recent` 按角色收口：管理员看全部，普通用户只看自己的操作，避免侧信道泄露他人私有文档；
 * - `page` / `exportCsv` 供管理员按动作、操作人、目标文档、IP 与时间范围分页审查及导出留档。
 */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
  ) {}

  /** 记录一条审计日志（不 await；失败记 warn 告警） */
  record(params: {
    actor: Pick<AuthUser, 'userId' | 'username' | 'realName'>;
    action: string;
    targetType: string;
    targetId?: string | null;
    targetName?: string | null;
    detail?: string | null;
    ip?: string | null;
    userAgent?: string | null;
  }): void {
    const reqCtx = getAuditRequestContext();
    const ip =
      params.ip !== undefined
        ? normalizeClientIp(params.ip)
        : (reqCtx?.ip ?? null);
    const userAgent =
      params.userAgent !== undefined
        ? normalizeUserAgent(params.userAgent)
        : (reqCtx?.userAgent ?? null);

    void this.em
      .insert(AuditLogEntity, {
        id: nextSnowflakeId(),
        actorId: params.actor.userId,
        actorName: params.actor.realName ?? params.actor.username,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId ?? null,
        targetName: params.targetName ?? null,
        detail: params.detail ?? null,
        ip,
        userAgent,
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `写入审计日志失败：action=${params.action}, actorId=${params.actor.userId}, targetId=${params.targetId ?? '-'}, ${msg}`,
        );
      });
  }

  /** 最近操作记录（管理员看全部；普通用户只看自己的） */
  async recent(user: AuthUser, limit = 10): Promise<AuditLogView[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const qb = this.em
      .createQueryBuilder(AuditLogEntity, 'log')
      .orderBy('log.created_at', 'DESC')
      .take(safeLimit);

    if (!user.roles.includes(RoleCode.ADMIN)) {
      qb.where('log.actor_id = :actorId', { actorId: user.userId });
    }

    const rows = await qb.getMany();
    return this.toViews(rows);
  }

  /** 管理员按条件分页查询审计日志 */
  async page(query: PageAuditLogDto): Promise<AuditLogPageResult> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const qb = this.buildFilteredQuery(query)
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    const items = await this.toViews(rows);
    return { items, total, page, pageSize };
  }

  /** 管理员按当前筛选条件导出审计日志 CSV（带 UTF-8 BOM 与单次条数上限保护） */
  async exportCsv(query: ExportAuditLogDto): Promise<AuditLogExportResult> {
    const qb = this.buildFilteredQuery(query).take(AUDIT_EXPORT_MAX_ROWS + 1);
    const rows = await qb.getMany();
    const truncated = rows.length > AUDIT_EXPORT_MAX_ROWS;
    const sliced = truncated ? rows.slice(0, AUDIT_EXPORT_MAX_ROWS) : rows;

    const header = [
      '操作时间',
      '操作人',
      '操作人ID',
      '操作类型',
      '操作编码',
      '目标类型',
      '目标ID',
      '目标名称',
      '补充说明',
      '客户端IP',
      '终端环境',
      'User-Agent',
    ];

    const lines = [header.map(escapeCsvCell).join(',')];
    for (const row of sliced) {
      lines.push(
        [
          formatExportTime(row.createdAt),
          row.actorName,
          row.actorId,
          ACTION_LABELS[row.action] ?? row.action,
          row.action,
          row.targetType,
          row.targetId ?? '',
          row.targetName ?? '',
          row.detail ?? '',
          row.ip ?? '',
          formatUserAgentSummary(row.userAgent),
          row.userAgent ?? '',
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }

    return {
      csv: `\uFEFF${lines.join('\r\n')}\r\n`,
      count: sliced.length,
      truncated,
      filename: buildExportFilename(),
    };
  }

  private buildFilteredQuery(
    query: FilterAuditLogDto,
  ): SelectQueryBuilder<AuditLogEntity> {
    const qb = this.em
      .createQueryBuilder(AuditLogEntity, 'log')
      .orderBy('log.created_at', 'DESC');

    if (query.action?.trim()) {
      qb.andWhere('log.action = :action', { action: query.action.trim() });
    }
    if (query.actorId?.trim()) {
      qb.andWhere('log.actor_id = :actorId', { actorId: query.actorId.trim() });
    }
    if (query.targetId?.trim()) {
      qb.andWhere('log.target_id = :targetId', {
        targetId: query.targetId.trim(),
      });
    }
    if (query.ip?.trim()) {
      const escapedIp = query.ip.trim().replace(/[%_\\]/g, '\\$&');
      qb.andWhere('log.ip ILIKE :ip', { ip: `%${escapedIp}%` });
    }
    if (query.from) {
      qb.andWhere('log.created_at >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('log.created_at <= :to', { to: new Date(query.to) });
    }
    return qb;
  }

  private async toViews(rows: AuditLogEntity[]): Promise<AuditLogView[]> {
    if (!rows.length) return [];

    // 判断「相关文档」是否仍存在：审计记录必须保留（含删除操作的记录），
    // 但软删文档不再给可点链接，避免用户点进去看到 404。
    const docIds = [
      ...new Set(
        rows
          .filter(
            (row) => row.targetType === 'document' && Boolean(row.targetId),
          )
          .map((row) => row.targetId as string),
      ),
    ];
    const aliveIds = docIds.length
      ? new Set(
          (
            await this.em.find(DocumentEntity, {
              where: { id: In(docIds), deleted: false },
              select: { id: true },
            })
          ).map((doc) => doc.id),
        )
      : new Set<string>();

    return rows.map((row) => ({
      id: row.id,
      actorId: row.actorId,
      actorName: row.actorName,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      targetName: row.targetName,
      detail: row.detail,
      ip: row.ip ?? null,
      userAgent: row.userAgent ?? null,
      createdAt: row.createdAt,
      targetExists:
        row.targetType === 'document' && row.targetId
          ? aliveIds.has(row.targetId)
          : false,
    }));
  }
}
