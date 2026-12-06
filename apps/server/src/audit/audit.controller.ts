import {
  Controller,
  Get,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuditLogService } from './audit-log.service.js';
import {
  ExportAuditLogDto,
  PageAuditLogDto,
  QueryAuditLogDto,
} from './dto/query-audit-log.dto.js';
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

  /** 管理员分页检索审计日志（支持按 action / actorId / targetId / ip / 时间段筛选） */
  @Get('logs/page')
  @Roles(RoleCode.ADMIN)
  page(@Query() query: PageAuditLogDto) {
    return this.audit.page(query);
  }

  /** 管理员按筛选条件导出审计日志 CSV（上限 5000 条） */
  @Get('logs/export')
  @Roles(RoleCode.ADMIN)
  async exportCsv(
    @Query() query: ExportAuditLogDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const result = await this.audit.exportCsv(query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.filename}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Audit-Export-Count', String(result.count));
    res.setHeader('X-Audit-Export-Truncated', result.truncated ? 'true' : 'false');
    return new StreamableFile(Buffer.from(result.csv, 'utf8'));
  }
}
