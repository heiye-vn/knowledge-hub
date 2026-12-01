import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import {
  DEFAULT_REDIS_HOST,
  DEFAULT_REDIS_PORT,
  REDIS_CONNECT_TIMEOUT_MS,
} from '../mq/mq.constants.js';
import { describeError } from '../mq/mq-error.util.js';

/**
 * Redis 通用薄封装：一条连接 + 5 个原语方法，供所有需要 KV 语义的服务复用。
 *
 * 连接建立沿用 TokenRevocationService 验证过的模式：
 * lazyConnect + Promise.race 限时探测——`new Redis()` 对象创建不代表连得上，
 * 不显式探测会得到一个假装可用的客户端（详见 mq.constants 的【易错】注释）。
 *
 * 降级哲学分两类，由调用方按功能性质选择：
 * - fail-open（可用性优先）：吊销黑名单、队列类，isAvailable() 为 false 时自行放行；
 * - fail-closed（安全优先）：激活 token / 重置验证码等验证类功能，
 *   调用 assertAvailable()，Redis 不可用时直接 503——闸门断电不能等于敞开。
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private readonly enabled: boolean;

  constructor(private readonly config: ConfigService) {
    this.enabled = this.config.get<string>('REDIS_ENABLED', 'true') !== 'false';
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) {
      this.logger.warn('Redis 已禁用（REDIS_ENABLED=false），依赖 Redis 的功能不可用');
      return;
    }

    const host = this.config.get<string>('REDIS_HOST', DEFAULT_REDIS_HOST);
    const port = Number(this.config.get('REDIS_PORT', DEFAULT_REDIS_PORT));

    try {
      this.client = new Redis({ host, port, lazyConnect: true });
      this.client.on('error', (err: Error) => {
        this.logger.warn(`Redis 连接异常：${describeError(err)}`);
      });
      await Promise.race([
        this.client.connect(),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('connect timeout')),
            Number(
              this.config.get('REDIS_CONNECT_TIMEOUT_MS', REDIS_CONNECT_TIMEOUT_MS),
            ),
          ),
        ),
      ]);
      this.logger.log(`Redis 已连接 ${host}:${port}`);
    } catch (error) {
      this.logger.warn(
        `Redis 连接失败，依赖 Redis 的功能将按各服务策略降级：${describeError(error)}`,
      );
      this.client = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit().catch(() => undefined);
  }

  /** 配置层面是否启用（与连接是否可用区分，供健康检查标记 disabled） */
  isEnabled(): boolean {
    return this.enabled;
  }

  /** 连接是否可用（fail-open 场景由调用方据此自行决策） */
  isAvailable(): boolean {
    return this.client !== null;
  }

  /** 主动探活；连接不可用时抛错，由调用方决定超时与降级策略 */
  async ping(): Promise<void> {
    this.assertAvailable();
    await this.client!.ping();
  }

  /** fail-closed 场景入口：验证类功能 Redis 不可用直接 503，绝不放行 */
  assertAvailable(): void {
    if (!this.client) {
      throw new ServiceUnavailableException('服务暂时不可用，请稍后再试');
    }
  }

  async get(key: string): Promise<string | null> {
    this.assertAvailable();
    return this.client!.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.assertAvailable();
    if (ttlSeconds !== undefined) {
      await this.client!.set(key, value, 'EX', ttlSeconds);
      return;
    }
    await this.client!.set(key, value);
  }

  /**
   * 仅当键不存在时写入并设置过期时间（Redis SET NX EX 原子语义）。
   * 返回 true 表示本次抢占成功，false 表示键已存在。
   */
  async setNxEx(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    this.assertAvailable();
    const res = await this.client!.set(
      key,
      value,
      'EX',
      Math.max(1, Math.floor(ttlSeconds)),
      'NX',
    );
    return res === 'OK';
  }

  async del(...keys: string[]): Promise<void> {
    this.assertAvailable();
    await this.client!.del(...keys);
  }

  async ttl(key: string): Promise<number> {
    this.assertAvailable();
    return this.client!.ttl(key);
  }

  /**
   * 计数 + 首次写入设置 TTL（Lua 保证原子）。
   * 用于限流与失败次数统计：INCR 与 EXPIRE 分开执行时，进程在两步之间退出
   * 会留下永不过期的计数键，必须合成一次调用。
   */
  async incrementWithTtl(key: string, ttlSeconds: number): Promise<number> {
    this.assertAvailable();
    const result = await this.client!.eval(
      "local c = redis.call('INCR', KEYS[1])\n" +
        "if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end\n" +
        'return c',
      1,
      key,
      Math.max(1, Math.floor(ttlSeconds)),
    );
    return Number(result);
  }

  /**
   * 累加计数并在键尚未设置过期时间时设置 TTL（Lua 保证原子）。
   * 用于按日累计 Token 用量等可变步长指标，避免任意步长跳过过期设置。
   */
  async incrementByWithTtl(
    key: string,
    delta: number,
    ttlSeconds: number,
  ): Promise<number> {
    this.assertAvailable();
    const safeDelta = Math.max(0, Math.floor(delta));
    const result = await this.client!.eval(
      "local c = redis.call('INCRBY', KEYS[1], ARGV[1])\n" +
        "if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end\n" +
        'return c',
      1,
      key,
      safeDelta,
      Math.max(1, Math.floor(ttlSeconds)),
    );
    return Number(result);
  }

  /** 读取 List 全部元素，保持插入顺序 */
  async listRange(key: string): Promise<string[]> {
    this.assertAvailable();
    return this.client!.lrange(key, 0, -1);
  }

  /**
   * 追加元素到窗口 List，裁剪到最近 maxLen 条并刷新 TTL（单条 Lua 原子）。
   *
   * 相比「读窗口 → 拼接 → 整体覆盖写」，追加写不会因为两个请求共享同一份
   * 过期快照而互相覆盖。裁剪与续期同一批执行，避免进程中断留下无 TTL 的键。
   */
  async appendListWindow(
    key: string,
    values: string[],
    maxLen: number,
    ttlSeconds: number,
  ): Promise<number> {
    this.assertAvailable();
    if (!values.length) return 0;
    const result = await this.client!.eval(
      "for i = 1, #ARGV - 2 do redis.call('RPUSH', KEYS[1], ARGV[i]) end\n" +
        "redis.call('LTRIM', KEYS[1], -tonumber(ARGV[#ARGV - 1]), -1)\n" +
        "redis.call('EXPIRE', KEYS[1], tonumber(ARGV[#ARGV]))\n" +
        'return redis.call("LLEN", KEYS[1])',
      1,
      key,
      ...values,
      Math.max(1, Math.floor(maxLen)),
      Math.max(1, Math.floor(ttlSeconds)),
    );
    return Number(result);
  }

  /**
   * 用给定元素整体替换窗口 List（回填 / 预算收敛场景）。
   * 空数组等价于删键：留一个空 List 会让下次读取命中空窗口而不回源数据库。
   */
  async replaceListWindow(
    key: string,
    values: string[],
    maxLen: number,
    ttlSeconds: number,
  ): Promise<number> {
    this.assertAvailable();
    if (!values.length) {
      await this.client!.del(key);
      return 0;
    }
    const result = await this.client!.eval(
      "redis.call('DEL', KEYS[1])\n" +
        "for i = 1, #ARGV - 2 do redis.call('RPUSH', KEYS[1], ARGV[i]) end\n" +
        "redis.call('LTRIM', KEYS[1], -tonumber(ARGV[#ARGV - 1]), -1)\n" +
        "redis.call('EXPIRE', KEYS[1], tonumber(ARGV[#ARGV]))\n" +
        'return redis.call("LLEN", KEYS[1])',
      1,
      key,
      ...values,
      Math.max(1, Math.floor(maxLen)),
      Math.max(1, Math.floor(ttlSeconds)),
    );
    return Number(result);
  }
}
