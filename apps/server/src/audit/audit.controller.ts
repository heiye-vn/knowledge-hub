import { Controller, Get, Query } from '@nestjs/common';
import { AuditLogService } from './audit-log.service.js';
import { PageAuditLogDto, QueryAuditLogDto } from './dto/query-audit-log.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';

@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditLogService) {}

  /** 最近操作记录（默认 10 条；管理员看全部，普通用户只看自己的） */
  @Get('logs')
  recent(@Query() query: QueryAuditLogDto, @CurrentUser() user: AuthUser) {
    return this.audit.recent(user, query.limit ?? 10);
  }

  /** 管理员分页检索审计日志（支持按 action / actorId / targetId / 时间段筛选） */
  @Get('logs/page')
  @Roles(RoleCode.ADMIN)
  page(@Query() query: PageAuditLogDto) {
    return this.audit.page(query);
  }
}
