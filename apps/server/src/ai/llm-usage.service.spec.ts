import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EntityManager } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';
import { LlmFactory } from '../model/llm.factory.js';
import type { RedisService } from '../redis/redis.service.js';
import { LlmUsageEntity } from './entities/llm-usage.entity.js';
import { runWithLlmUsageContext } from './llm-usage-context.js';
import { LlmUsageService } from './llm-usage.service.js';

function makeService(
  opts: {
    quota?: string;
    redisAvailable?: boolean;
    redisUsed?: string | null;
    insertError?: Error;
    rawQueries?: Array<Record<string, unknown>[]>;
    users?: Array<{ id: string; username: string; realName: string | null }>;
  } = {},
) {
  const inserted: Array<Record<string, unknown>> = [];
  const rawQueue = [...(opts.rawQueries ?? [[], [], [], []])];

  const makeQb = () => {
    const qb = {
      where: vi.fn(() => qb),
      andWhere: vi.fn(() => qb),
      select: vi.fn(() => qb),
      addSelect: vi.fn(() => qb),
      groupBy: vi.fn(() => qb),
      orderBy: vi.fn(() => qb),
      limit: vi.fn(() => qb),
      getRawOne: vi.fn(async () => rawQueue.shift()?.[0] ?? null),
      getRawMany: vi.fn(async () => rawQueue.shift() ?? []),
    };
    return qb;
  };

  const em = {
    insert: vi.fn(async (_entity: unknown, row: Record<string, unknown>) => {
      if (opts.insertError) throw opts.insertError;
      inserted.push(row);
    }),
    createQueryBuilder: vi.fn(() => makeQb()),
    find: vi.fn(async () => opts.users ?? []),
  };

  const config = {
    get: (key: string, fallback?: unknown) => {
      if (key === 'CHAT_DAILY_TOKEN_QUOTA') return opts.quota ?? fallback;
      if (key === 'LLM_API_KEY') return 'test-key';
      return fallback;
    },
  } as unknown as ConfigService;

  const redis = {
    isAvailable: () => opts.redisAvailable ?? true,
    get: vi.fn(async () => opts.redisUsed ?? null),
    incrementByWithTtl: vi.fn(async () => 100),
  };

  const llmFactory = new LlmFactory(config);
  const service = new LlmUsageService(
    em as unknown as EntityManager,
    config,
    redis as unknown as RedisService,
    llmFactory,
  );
  service.onModuleInit();

  return { service, em, redis, llmFactory, inserted };
}

describe('LlmUsageService', () => {
  it('注册工厂回调后，通过真实 usage_metadata 采集并落库、累加 Redis 日额度', async () => {
    const { service, redis, inserted } = makeService();
    const cb = service.createCallbackHandler('chat', 'qwen4-max');

    await runWithLlmUsageContext(
      { userId: '1001', sessionId: '8001' },
      async () => {
        cb.handleLLMStart?.({} as never, ['你是助手\n你好'], 'run-1');
        cb.handleLLMEnd?.(
          {
            llmOutput: {
              tokenUsage: {
                promptTokens: 120,
                completionTokens: 45,
                totalTokens: 165,
              },
            },
            generations: [[{ text: '你好，请问有什么可以帮您？' }]],
          },
          'run-1',
        );
        await new Promise((r) => setTimeout(r, 0));
      },
    );

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      userId: '1001',
      sessionId: '8001',
      purpose: 'chat',
      model: 'qwen4-max',
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
      isEstimated: false,
    });
    expect(redis.incrementByWithTtl).toHaveBeenCalledWith(
      expect.stringMatching(/^kh_ai:quota:daily:1001:\d{4}-\d{2}-\d{2}$/),
      165,
      48 * 3600,
    );
  });

  it('兼容 generation.message.usage_metadata 结构并识别非估算真实用量', async () => {
    const { service, inserted } = makeService();
    const cb = service.createCallbackHandler('rewrite', 'qwen-turbo');

    await runWithLlmUsageContext({ userId: '1001' }, async () => {
      cb.handleLLMStart?.({} as never, ['改写检索词'], 'run-meta');
      cb.handleLLMEnd?.(
        {
          generations: [
            [
              {
                text: '{"query":"加班餐补"}',
                message: {
                  content: '{"query":"加班餐补"}',
                  usage_metadata: {
                    input_tokens: 30,
                    output_tokens: 12,
                    total_tokens: 42,
                  },
                },
              } as never,
            ],
          ],
        },
        'run-meta',
      );
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(inserted[0]).toMatchObject({
      purpose: 'rewrite',
      promptTokens: 30,
      completionTokens: 12,
      totalTokens: 42,
      isEstimated: false,
    });
  });

  it('未返回真实 usage 时按字符启发式估算兜底（isEstimated=true），落库失败不抛异常', async () => {
    const { service, em, inserted } = makeService({
      insertError: new Error('pg down'),
    });
    const cb = service.createCallbackHandler('chat', 'qwen4-max');

    await runWithLlmUsageContext({ userId: '1002' }, async () => {
      cb.handleLLMStart?.({} as never, ['报销流程是什么'], 'run-est');
      cb.handleLLMEnd?.(
        {
          generations: [[{ text: '请通过 OA 提交差旅报销单' }]],
        },
        'run-est',
      );
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(inserted).toHaveLength(0);
    expect(em.insert).toHaveBeenCalledWith(
      LlmUsageEntity,
      expect.objectContaining({
        userId: '1002',
        purpose: 'chat',
        isEstimated: true,
      }),
    );
    const row = em.insert.mock.calls[0][1] as Record<string, number>;
    expect(row.promptTokens).toBeGreaterThan(0);
    expect(row.completionTokens).toBeGreaterThan(0);
    expect(row.totalTokens).toBe(row.promptTokens + row.completionTokens);
  });

  it('assertWithinDailyQuota：未配置不限制，超额抛 429，Redis 不可用 fail-open', async () => {
    const unlimited = makeService({ quota: '0', redisUsed: '999999' });
    await expect(
      unlimited.service.assertWithinDailyQuota('1001'),
    ).resolves.toBeUndefined();

    const ok = makeService({ quota: '1000', redisUsed: '999' });
    await expect(
      ok.service.assertWithinDailyQuota('1001'),
    ).resolves.toBeUndefined();

    const exceeded = makeService({ quota: '1000', redisUsed: '1000' });
    await expect(
      exceeded.service.assertWithinDailyQuota('1001'),
    ).rejects.toMatchObject({
      status: 429,
      message: expect.stringContaining('今日 AI 问答额度已用完'),
    });

    const redisDown = makeService({ quota: '1000', redisAvailable: false });
    await expect(
      redisDown.service.assertWithinDailyQuota('1001'),
    ).resolves.toBeUndefined();
  });

  it('getSummary 校对日期跨度并聚合汇总及用户名回填', async () => {
    const { service } = makeService({
      rawQueries: [
        [
          {
            calls: '3',
            promptTokens: '300',
            completionTokens: '120',
            totalTokens: '420',
            estimatedCalls: '1',
          },
        ],
        [
          {
            purpose: 'chat',
            calls: '2',
            promptTokens: '250',
            completionTokens: '100',
            totalTokens: '350',
            estimatedCalls: '1',
          },
        ],
        [
          {
            date: '2026-11-29',
            calls: '3',
            promptTokens: '300',
            completionTokens: '120',
            totalTokens: '420',
            estimatedCalls: '1',
          },
        ],
        [
          {
            userId: '1001',
            calls: '3',
            promptTokens: '300',
            completionTokens: '120',
            totalTokens: '420',
            estimatedCalls: '1',
          },
        ],
      ],
      users: [{ id: '1001', username: 'alice', realName: '张爱丽' }],
    });

    await expect(
      service.getSummary({ startDate: '2026-11-30', endDate: '2026-11-20' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.getSummary({ startDate: '2026-01-01', endDate: '2026-06-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const summary = await service.getSummary({
      startDate: '2026-11-23',
      endDate: '2026-11-29',
    });
    expect(summary.range).toEqual({
      startDate: '2026-11-23',
      endDate: '2026-11-29',
    });
    expect(summary.totals).toEqual({
      calls: 3,
      promptTokens: 300,
      completionTokens: 120,
      totalTokens: 420,
      estimatedCalls: 1,
    });
    expect(summary.byPurpose[0]).toMatchObject({
      purpose: 'chat',
      totalTokens: 350,
    });
    expect(summary.byDay[0]).toMatchObject({ date: '2026-11-29', calls: 3 });
    expect(summary.topUsers[0]).toEqual({
      userId: '1001',
      username: 'alice',
      realName: '张爱丽',
      calls: 3,
      promptTokens: 300,
      completionTokens: 120,
      totalTokens: 420,
      estimatedCalls: 1,
    });
  });
});
