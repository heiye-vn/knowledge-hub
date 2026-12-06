import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  extractAuditRequestMeta,
  runWithAuditRequestContext,
} from './audit-request-context.js';

/**
 * 全局请求上下文中间件：
 * 将每次 HTTP 请求的客户端 IP 与 User-Agent 写入 AsyncLocalStorage，
 * 业务层调用 AuditLogService.record() 时自动读取，无需透传 Request 对象。
 */
@Injectable()
export class AuditContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    const meta = extractAuditRequestMeta(req);
    runWithAuditRequestContext(meta, () => {
      next();
    });
  }
}
