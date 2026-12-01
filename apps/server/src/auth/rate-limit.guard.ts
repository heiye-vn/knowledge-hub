import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RedisService } from '../redis/redis.service.js';
import {
  AUTH_RATE_LIMIT_KEY,
  type RateLimitDimension,
  type RateLimitRule,
} from './rate-limit.decorator.js';

const KEY_PREFIX = 'kh_auth:rate:';

/**
 * 接口限流守卫（Redis 计数，多实例共享）。
 *
 * 【降级决策】Redis 不可用时 **fail-open**：限流是防滥用，不是身份核验；
 * 若 fail-closed，Redis 抖动会把登录与问答入口整体打死。与之相对，
 * 验证码校验本身是 fail-closed（见 PasswordResetService），两者方向刻意相反。
 *
 * 【易错】INCR 与 EXPIRE 必须原子（Lua）：分两步时进程在中间退出会留下
 * 永不过期的计数键，该账号/IP/用户会被永久限流。
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(AuthRateLimitGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rules = this.reflector.getAllAndOverride<RateLimitRule[]>(
      AUTH_RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!rules?.length) return true;

    if (!this.redis.isAvailable()) {
      this.logger.warn('Redis 不可用，限流降级放行（fail-open）');
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    for (const rule of rules) {
      const limit = this.resolveLimit(rule);
      if (limit <= 0) continue;

      const value = this.resolveDimension(rule.dimension, request);
      // 账号/用户维度取不到值（如注册只带 username、重置只带 email）时跳过该规则
      if (!value) continue;

      const key = `${KEY_PREFIX}${routeOf(request)}:${rule.dimension}:${value}`;
      let count: number;
      try {
        count = await this.redis.incrementWithTtl(key, rule.windowSeconds);
      } catch (error) {
        this.logger.warn(
          `限流计数失败，降级放行：${error instanceof Error ? error.message : String(error)}`,
        );
        return true;
      }

      if (count > limit) {
        const retryAfter = await this.redis
          .ttl(key)
          .catch(() => rule.windowSeconds);
        response.setHeader?.('Retry-After', String(Math.max(1, retryAfter)));
        throw new HttpException(
          '请求过于频繁，请稍后再试',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    return true;
  }

  private resolveLimit(rule: RateLimitRule): number {
    if (rule.limitEnv && this.config) {
      const raw = this.config.get<string | number>(rule.limitEnv);
      if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return Math.floor(parsed);
        }
      }
    }
    return rule.limit;
  }

  private resolveDimension(
    dimension: RateLimitDimension,
    request: Request,
  ): string | null {
    if (dimension === 'ip') {
      return request.ip ?? request.socket?.remoteAddress ?? null;
    }

    if (dimension === 'user') {
      const user = (request as Request & { user?: { userId?: string } }).user;
      return typeof user?.userId === 'string' && user.userId
        ? user.userId
        : null;
    }

    const body = (request.body ?? {}) as Record<string, unknown>;
    if (dimension === 'account') {
      const account = body.username ?? body.email;
      return typeof account === 'string' ? account.toLowerCase() : null;
    }
    return typeof body.email === 'string' ? body.email.toLowerCase() : null;
  }
}

function routeOf(request: Request): string {
  const path = request.route?.path;
  return typeof path === 'string' ? path : request.path ?? 'unknown';
}
