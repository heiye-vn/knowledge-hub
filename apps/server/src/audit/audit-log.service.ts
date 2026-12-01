import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In } from 'typeorm';
import { nextSnowflakeId } from '../common/snowflake-id.js';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { DocumentEntity } from '../document/entities/document.entity.js';
import { AuditLogEntity } from './audit-log.entity.js';
import type { PageAuditLogDto } from './dto/query-audit-log.dto.js';

/** 对外返回的操作记录（前端首页「近期操作记录」直接消费） */
export interface AuditLogView {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  targetName: string | null;
  detail: string | null;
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

/**
 * 审计日志
 *
 * - `record` 是 fire-and-forget：写入失败记录 warn 告警，绝不静默吞错或阻断业务主流程；
 * - `recent` 按角色收口：管理员看全部，普通用户只看自己的操作，避免侧信道泄露他人私有文档；
 * - `page` 供管理员按动作（如 `admin_view_private`）、操作人、目标文档与时间范围分页审查。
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
  }): void {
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

  /** 管理员按条件分页查询审计日志（支持筛选 admin_view_private / 操作人 / 文档 / 时间段） */
  async page(query: PageAuditLogDto): Promise<AuditLogPageResult> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const qb = this.em
      .createQueryBuilder(AuditLogEntity, 'log')
      .orderBy('log.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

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
    if (query.from) {
      qb.andWhere('log.created_at >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('log.created_at <= :to', { to: new Date(query.to) });
    }

    const [rows, total] = await qb.getManyAndCount();
    const items = await this.toViews(rows);
    return { items, total, page, pageSize };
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
      createdAt: row.createdAt,
      targetExists:
        row.targetType === 'document' && row.targetId
          ? aliveIds.has(row.targetId)
          : false,
    }));
  }
}
