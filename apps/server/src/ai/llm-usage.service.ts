import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import type { CallbackHandlerMethods } from '@langchain/core/callbacks/base';
import { EntityManager, In } from 'typeorm';
import { nextSnowflakeId } from '../common/snowflake-id.js';
import { LlmFactory } from '../model/llm.factory.js';
import type { LlmPurpose } from '../model/model-config.js';
import { RedisService } from '../redis/redis.service.js';
import { UserEntity } from '../user/entities/user.entity.js';
import { LlmUsageEntity } from './entities/llm-usage.entity.js';
import { getLlmUsageContext } from './llm-usage-context.js';
import type { QueryUsageSummaryDto } from './dto/usage.dto.js';

const DAILY_QUOTA_KEY_PREFIX = 'kh_ai:quota:daily:';
const DAILY_QUOTA_TTL_SECONDS = 48 * 3600;
const MAX_PENDING_RUNS = 2000;
const MAX_QUERY_DAYS = 90;

export type UsageTotals = {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCalls: number;
};

export type UsageSummary = {
  range: { startDate: string; endDate: string };
  totals: UsageTotals;
  byPurpose: Array<{ purpose: string } & UsageTotals>;
  byDay: Array<{ date: string } & UsageTotals>;
  topUsers: Array<
    {
      userId: string;
      username: string | null;
      realName: string | null;
    } & UsageTotals
  >;
};

type ExtractedUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

function estimateTokens(text: string): number {
  const bytes = Buffer.byteLength(text, 'utf8');
  return bytes > 0 ? Math.max(1, Math.ceil(bytes / 3)) : 0;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function toNonNegInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function readUsageFields(obj: Record<string, unknown> | null): ExtractedUsage | null {
  if (!obj) return null;
  const promptTokens = toNonNegInt(
    obj.promptTokens ?? obj.prompt_tokens ?? obj.input_tokens,
  );
  const completionTokens = toNonNegInt(
    obj.completionTokens ?? obj.completion_tokens ?? obj.output_tokens,
  );
  const rawTotal = toNonNegInt(obj.totalTokens ?? obj.total_tokens);
  const totalTokens = rawTotal > 0 ? rawTotal : promptTokens + completionTokens;
  if (totalTokens <= 0) return null;
  return { promptTokens, completionTokens, totalTokens };
}

function messageContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      const rec = asRecord(part);
      return rec && typeof rec.text === 'string' ? rec.text : '';
    })
    .join('');
}

function extractOutputDetails(output: unknown): {
  real: ExtractedUsage | null;
  outputText: string;
} {
  const rec = asRecord(output);
  if (!rec) return { real: null, outputText: '' };

  const llmOut = asRecord(rec.llmOutput);
  const direct =
    readUsageFields(asRecord(llmOut?.tokenUsage)) ??
    readUsageFields(asRecord(llmOut?.usage));

  const generations = Array.isArray(rec.generations) ? rec.generations : [];
  const textParts: string[] = [];
  let genPrompt = 0;
  let genCompletion = 0;
  let genTotal = 0;
  let hasGenUsage = false;

  for (const group of generations) {
    const items = Array.isArray(group) ? group : [group];
    for (const item of items) {
      const gen = asRecord(item);
      if (!gen) continue;
      if (typeof gen.text === 'string' && gen.text) {
        textParts.push(gen.text);
      }
      const msg = asRecord(gen.message);
      if (msg) {
        const msgTxt = messageContentToText(msg.content);
        if (msgTxt && !gen.text) textParts.push(msgTxt);
        const respMeta = asRecord(msg.response_metadata);
        const msgUsage =
          readUsageFields(asRecord(msg.usage_metadata)) ??
          readUsageFields(asRecord(respMeta?.tokenUsage)) ??
          readUsageFields(asRecord(respMeta?.usage));
        if (msgUsage) {
          hasGenUsage = true;
          genPrompt += msgUsage.promptTokens;
          genCompletion += msgUsage.completionTokens;
          genTotal += msgUsage.totalTokens;
        }
      }
    }
  }

  const real =
    direct ??
    (hasGenUsage && genTotal > 0
      ? {
          promptTokens: genPrompt,
          completionTokens: genCompletion,
          totalTokens: genTotal,
        }
      : null);

  return { real, outputText: textParts.join('\n') };
}

function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseStrictDate(raw: string, label: string): Date {
  const [y, m, d] = raw.split('-').map(Number);
  const date = new Date(y, m - 1, d, 0, 0, 0, 0);
  if (
    date.getFullYear() !== y ||
    date.getMonth() !== m - 1 ||
    date.getDate() !== d
  ) {
    throw new BadRequestException(`${label} 不是合法日期`);
  }
  return date;
}

/**
 * LLM Token 记账、日配额检查与聚合查询服务。
 *
 * - 启动期向全局 `LlmFactory` 注册回调，统一采集全链路模型调用用量；
 * - 未返回真实 `usage_metadata`（如流式兼容关闭 streamUsage）时，按 UTF-8
 *   字节启发式估算兜底并标记 `isEstimated=true`，绝不因统计异常打断回答；
 * - 日配额由 Redis 原子累加与判定，Redis 不可用时遵循限流同款 fail-open 策略。
 */
@Injectable()
export class LlmUsageService implements OnModuleInit {
  private readonly logger = new Logger(LlmUsageService.name);
  private readonly pendingPrompts = new Map<string, number>();

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly llmFactory: LlmFactory,
  ) {}

  onModuleInit(): void {
    this.llmFactory.registerCallbackProvider(({ purpose, model }) =>
      this.createCallbackHandler(purpose, model),
    );
  }

  /** 构建挂接到 ChatOpenAI 实例的用量采集回调 */
  createCallbackHandler(
    purpose: LlmPurpose,
    model: string,
  ): CallbackHandlerMethods {
    return {
      handleLLMStart: (_llm: unknown, prompts: string[], runId: string) => {
        try {
          const estimated = estimateTokens(prompts.join('\n'));
          if (this.pendingPrompts.size >= MAX_PENDING_RUNS) {
            const oldestKey = this.pendingPrompts.keys().next().value;
            if (oldestKey !== undefined) {
              this.pendingPrompts.delete(oldestKey);
            }
          }
          this.pendingPrompts.set(runId, estimated);
        } catch {
          // 忽略统计期意外异常，绝不阻塞 LLM 主调用
        }
      },
      handleLLMError: (_err: unknown, runId: string) => {
        this.pendingPrompts.delete(runId);
      },
      handleLLMEnd: (output: unknown, runId: string) => {
        try {
          const promptEstimate = this.pendingPrompts.get(runId) ?? 0;
          this.pendingPrompts.delete(runId);
          const { real, outputText } = extractOutputDetails(output);

          let promptTokens = 0;
          let completionTokens = 0;
          let totalTokens = 0;
          let isEstimated = false;

          if (real) {
            ({ promptTokens, completionTokens, totalTokens } = real);
          } else {
            promptTokens = promptEstimate;
            completionTokens = estimateTokens(outputText);
            totalTokens = promptTokens + completionTokens;
            isEstimated = true;
          }

          if (totalTokens <= 0) return;
          const ctx = getLlmUsageContext();
          void this.recordUsage({
            userId: ctx?.userId,
            sessionId: ctx?.sessionId,
            purpose,
            model,
            promptTokens,
            completionTokens,
            totalTokens,
            isEstimated,
          });
        } catch {
          // 统计绝不影响主调用返回
        }
      },
    };
  }

  /** 落库并累加当日 Redis 用量（尽力而为，失败只告警） */
  async recordUsage(input: {
    userId?: string;
    sessionId?: string;
    purpose: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    isEstimated: boolean;
  }): Promise<void> {
    if (input.totalTokens <= 0) return;

    try {
      await this.em.insert(LlmUsageEntity, {
        id: nextSnowflakeId(),
        userId: input.userId ?? null,
        sessionId: input.sessionId ?? null,
        purpose: input.purpose,
        model: input.model.slice(0, 100),
        promptTokens: input.promptTokens,
        completionTokens: input.completionTokens,
        totalTokens: input.totalTokens,
        isEstimated: input.isEstimated,
      });
    } catch (error) {
      this.logger.warn(
        `写入 LLM 用量记录失败（不影响问答）：purpose=${input.purpose}, err=${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (input.userId && this.redis.isAvailable()) {
      try {
        const key = this.dailyQuotaKey(
          input.userId,
          formatLocalDate(new Date()),
        );
        await this.redis.incrementByWithTtl(
          key,
          input.totalTokens,
          DAILY_QUOTA_TTL_SECONDS,
        );
      } catch (error) {
        this.logger.warn(
          `累加用户日 Token 用量失败：userId=${input.userId}, err=${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** 检查当前用户今日 Token 是否超出配额（0 表示不限） */
  async assertWithinDailyQuota(userId: string): Promise<void> {
    const quota = Number(this.config.get('CHAT_DAILY_TOKEN_QUOTA', 0));
    if (!Number.isFinite(quota) || quota <= 0) return;

    if (!this.redis.isAvailable()) {
      this.logger.warn('Redis 不可用，日 Token 配额检查降级放行（fail-open）');
      return;
    }

    let rawUsed: string | null = null;
    try {
      rawUsed = await this.redis.get(
        this.dailyQuotaKey(userId, formatLocalDate(new Date())),
      );
    } catch (error) {
      this.logger.warn(
        `读取用户日 Token 用量失败，降级放行：${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const used = Number(rawUsed ?? 0);
    if (Number.isFinite(used) && used >= quota) {
      throw new HttpException(
        '今日 AI 问答额度已用完，请明日再试或联系管理员',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** 按日期区间、用户与用途聚合统计 LLM Token 消耗 */
  async getSummary(query: QueryUsageSummaryDto): Promise<UsageSummary> {
    const today = new Date();
    const endDateStr = query.endDate ?? formatLocalDate(today);
    const end = parseStrictDate(endDateStr, 'endDate');
    const start = query.startDate
      ? parseStrictDate(query.startDate, 'startDate')
      : new Date(
          end.getFullYear(),
          end.getMonth(),
          end.getDate() - 6,
          0,
          0,
          0,
          0,
        );
    const startDateStr = formatLocalDate(start);

    if (start > end) {
      throw new BadRequestException('startDate 不能晚于 endDate');
    }
    const daySpan =
      Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
    if (daySpan > MAX_QUERY_DAYS) {
      throw new BadRequestException(`查询跨度不能超过 ${MAX_QUERY_DAYS} 天`);
    }

    const endExclusive = new Date(
      end.getFullYear(),
      end.getMonth(),
      end.getDate() + 1,
      0,
      0,
      0,
      0,
    );

    const makeQb = () => {
      const qb = this.em
        .createQueryBuilder(LlmUsageEntity, 'u')
        .where('u.created_at >= :from', { from: start })
        .andWhere('u.created_at < :to', { to: endExclusive });
      if (query.userId) {
        qb.andWhere('u.user_id = :userId', { userId: query.userId });
      }
      if (query.purpose) {
        qb.andWhere('u.purpose = :purpose', { purpose: query.purpose });
      }
      return qb;
    };

    const addMetricCols = (qb: ReturnType<typeof makeQb>) =>
      qb
        .addSelect('COALESCE(SUM(u.prompt_tokens), 0)', 'promptTokens')
        .addSelect('COALESCE(SUM(u.completion_tokens), 0)', 'completionTokens')
        .addSelect('COALESCE(SUM(u.total_tokens), 0)', 'totalTokens')
        .addSelect(
          'COALESCE(SUM(CASE WHEN u.is_estimated THEN 1 ELSE 0 END), 0)',
          'estimatedCalls',
        );

    const [totalRow, purposeRows, dayRows, userRows] = await Promise.all([
      addMetricCols(makeQb().select('COUNT(*)', 'calls')).getRawOne<
        Record<string, unknown>
      >(),
      addMetricCols(
        makeQb().select('u.purpose', 'purpose').addSelect('COUNT(*)', 'calls'),
      )
        .groupBy('u.purpose')
        .orderBy('SUM(u.total_tokens)', 'DESC')
        .getRawMany<Record<string, unknown>>(),
      addMetricCols(
        makeQb()
          .select("TO_CHAR(u.created_at, 'YYYY-MM-DD')", 'date')
          .addSelect('COUNT(*)', 'calls'),
      )
        .groupBy("TO_CHAR(u.created_at, 'YYYY-MM-DD')")
        .orderBy("TO_CHAR(u.created_at, 'YYYY-MM-DD')", 'ASC')
        .getRawMany<Record<string, unknown>>(),
      addMetricCols(
        makeQb()
          .select('u.user_id', 'userId')
          .addSelect('COUNT(*)', 'calls'),
      )
        .andWhere('u.user_id IS NOT NULL')
        .groupBy('u.user_id')
        .orderBy('SUM(u.total_tokens)', 'DESC')
        .limit(20)
        .getRawMany<Record<string, unknown>>(),
    ]);

    const userIds = userRows
      .map((row) => readRawStr(row.userId))
      .filter(Boolean);
    const users = userIds.length
      ? await this.em.find(UserEntity, {
          where: { id: In(userIds) },
          select: { id: true, username: true, realName: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    return {
      range: { startDate: startDateStr, endDate: endDateStr },
      totals: mapTotals(totalRow),
      byPurpose: purposeRows.map((row) => ({
        purpose: readRawStr(row.purpose),
        ...mapTotals(row),
      })),
      byDay: dayRows.map((row) => ({
        date: readRawStr(row.date),
        ...mapTotals(row),
      })),
      topUsers: userRows.map((row) => {
        const uid = readRawStr(row.userId);
        const user = userMap.get(uid);
        return {
          userId: uid,
          username: user?.username ?? null,
          realName: user?.realName ?? null,
          ...mapTotals(row),
        };
      }),
    };
  }

  private dailyQuotaKey(userId: string, dateStr: string): string {
    return `${DAILY_QUOTA_KEY_PREFIX}${userId}:${dateStr}`;
  }
}

function readRawStr(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'bigint') return String(val);
  return '';
}

function mapTotals(row?: Record<string, unknown> | null): UsageTotals {
  return {
    calls: Number(row?.calls ?? 0),
    promptTokens: Number(row?.promptTokens ?? 0),
    completionTokens: Number(row?.completionTokens ?? 0),
    totalTokens: Number(row?.totalTokens ?? 0),
    estimatedCalls: Number(row?.estimatedCalls ?? 0),
  };
}
