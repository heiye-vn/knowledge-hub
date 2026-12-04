import { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { Runnable } from '@langchain/core/runnables';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmFactory } from '../model/llm.factory.js';
import {
  KgExtractionLlmOutput,
  buildExtractionSystemPrompt,
  isNoiseEntityName,
  kgExtractionResultSchema,
  normalizeEntityType,
  normalizeRelationType,
} from './constants/kg-schema.js';
import type { ExtractionResult } from './types/kg.types.js';

/** 单个 chunk 的抽取输入 */
export interface ExtractionInput {
  chunkId: string;
  content: string;
  heading?: string | null;
}

/** 抽取结果；失败时 error 有值且 entities/relations 为空 */
export interface ExtractionOutcome {
  chunkId: string;
  result: ExtractionResult;
  error?: string;
}

/** 送进 LLM 的正文上限（防超上下文，默认 4000 字符） */
const MAX_CONTENT_CHARS = 4000;

/**
 * 实体名匹配 key：NFKC 规范化 + 去空白 + 小写。
 * NFKC 会把「⼯」(U+2F2F) 这类兼容字符折叠成「工」(U+5DE5)，
 * 解决 LLM 在实体与关系里用不同字形导致关系被误杀的问题。
 */
function entityKey(raw: string): string {
  return raw.trim().normalize('NFKC').toLowerCase();
}

/**
 * 实体 / 关系抽取服务（KG 建图的 LLM 环节）
 *
 * 【关键架构与工程设计】
 * - **Key 回退链**：`LLM_API_KEY` → `EMBEDDING_API_KEY` → `OPENAI_API_KEY`。
 *   百炼的 chat 与 embedding 共用同一个 Key，无需重复配置。
 * - **批量并发抽取（`extractBatch`）**：按 `KG_EXTRACT_CONCURRENCY` 控制并发度，
 *   大幅缩短大文档建图总耗时。
 * - **关系可引用文档级实体池**：放宽端点必须在同一分块的限制，支持跨块建立关系。
 *
 * 降级：未配置 Key 时 `isConfigured()` 为 false，抽取阶段报错但不阻断应用启动。
 */
@Injectable()
export class ExtractionService {
  private readonly logger = new Logger(ExtractionService.name);
  /** 单 chunk 最多实体数，防止图爆炸 */
  private readonly maxEntities: number;
  private readonly maxRelations: number;
  private readonly concurrency: number;
  private structuredLlm: Runnable<
    BaseLanguageModelInput,
    KgExtractionLlmOutput
  > | null = null;
  /** 未配置 Key 时的原因，供日志与接口提示 */
  private readonly unavailableReason: string | null;

  constructor(
    private readonly config: ConfigService,
    @Optional() llmFactory?: LlmFactory,
  ) {
    // 收紧默认单块上限：结合去噪过滤将单篇实体规模收敛至核心知识骨架，
    // 防止单篇文档实体爆炸成“毛球”（支持通过 KG_MAX_ENTITIES / KG_MAX_RELATIONS 覆盖）。
    this.maxEntities = Number(config.get('KG_MAX_ENTITIES', 12));
    this.maxRelations = Number(config.get('KG_MAX_RELATIONS', 15));
    this.concurrency = Math.max(
      1,
      Number(config.get('KG_EXTRACT_CONCURRENCY', 3)),
    );

    const factory = llmFactory ?? new LlmFactory(config);
    const llm = factory.createChat('kg_extract');

    if (!llm) {
      this.unavailableReason =
        '未配置 LLM_API_KEY / EMBEDDING_API_KEY / OPENAI_API_KEY';
      return;
    }
    this.unavailableReason = null;

    this.structuredLlm = llm.withStructuredOutput(kgExtractionResultSchema, {
      name: 'extract_knowledge_graph',
    });
  }

  /** 是否配置了可用的 LLM */
  isConfigured(): boolean {
    return this.structuredLlm !== null;
  }

  /** 不可用时给出原因，避免调用方只看到一句「抽取失败」 */
  getUnavailableReason(): string | null {
    return this.unavailableReason;
  }

  /**
   * 对单个 chunk 抽取
   * @param knownEntities 文档级实体池；传入后允许关系引用前面块已抽到的实体
   */
  async extract(
    content: string,
    heading: string | null | undefined,
    documentTitle: string,
    knownEntities?: Set<string>,
  ): Promise<ExtractionResult> {
    if (!content?.trim()) return { entities: [], relations: [] };
    if (!this.structuredLlm) {
      throw new Error(`KG 抽取不可用：${this.unavailableReason}`);
    }

    const system = buildExtractionSystemPrompt(
      this.maxEntities,
      this.maxRelations,
    );
    const user = `文档标题: ${documentTitle}\n章节: ${heading ?? '无'}\n\n内容:\n${content.slice(0, MAX_CONTENT_CHARS)}`;

    const started = Date.now();
    const parsed = await this.structuredLlm.invoke([
      new SystemMessage(system),
      new HumanMessage(user),
    ]);
    const result = this.normalize(parsed, knownEntities, documentTitle);
    this.logger.log(
      `KG 抽取完成：elapsed=${Date.now() - started}ms, chars=${content.length}, ` +
        `raw=${parsed.entities?.length ?? 0}实体/${parsed.relations?.length ?? 0}关系, ` +
        `kept=${result.entities.length}实体/${result.relations.length}关系`,
    );

    return result;
  }

  /** 当前是否允许并发抽取 */
  getConcurrency(): number {
    return this.concurrency;
  }

  /**
   * 批量抽取（受并发度限制）。单块失败**不中断**其余块，错误随该块返回。
   *
   * 【容错设计】单块失败时把 error 一并返回，便于上层区分「文档未包含实体」
   * 与「LLM 异常未抽到」，由调用方决定是否发起重试。
   */
  async extractBatch(
    inputs: ExtractionInput[],
    documentTitle: string,
  ): Promise<ExtractionOutcome[]> {
    if (!inputs.length) return [];
    if (!this.structuredLlm) {
      const reason = this.unavailableReason ?? '未知原因';
      return inputs.map((i) => ({
        chunkId: i.chunkId,
        result: { chunkId: i.chunkId, entities: [], relations: [] },
        error: `KG 抽取不可用：${reason}`,
      }));
    }

    // 文档级实体池：一边抽一边累积，后面的块可以直接引用前面块抽到的实体。
    // 【易错】若只在最后用完整池「补救」，关系在第一次归一化时就已被丢弃，补不回来。
    const knownEntities = new Set<string>();
    const outcomes: ExtractionOutcome[] = Array.from({
      length: inputs.length,
    });
    let cursor = 0;

    const worker = async () => {
      while (cursor < inputs.length) {
        const index = cursor++;
        const input = inputs[index];
        try {
          const result = await this.extract(
            input.content,
            input.heading,
            documentTitle,
            knownEntities,
          );
          for (const e of result.entities) knownEntities.add(e.name);
          outcomes[index] = { chunkId: input.chunkId, result };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `KG 抽取失败：documentTitle=${documentTitle}, chunkId=${input.chunkId}, ${message}`,
          );
          outcomes[index] = {
            chunkId: input.chunkId,
            result: { chunkId: input.chunkId, entities: [], relations: [] },
            error: message,
          };
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, inputs.length) }, worker),
    );

    return outcomes;
  }

  /**
   * 归一化 LLM 输出：去噪过滤、截断数量、规范类型、丢弃挂空实体的关系。
   * 公开以便单测覆盖（无需真实 LLM）。
   */
  normalize(
    parsed: KgExtractionLlmOutput,
    knownEntities?: Set<string>,
    documentTitle?: string,
  ): ExtractionResult {
    // ① 先过滤噪音实体并建**全量**实体池（不截断、按规范化 key 去重）
    // 【处理顺序要点】
    // - 噪音实体（纯条款号、日期/时长字面量、元信息词、文档标题自指）先剔除，
    //   指向它们的低价值关系随后在步骤②中自动丢弃；
    // - 有效实体先完整入池，再校验关系，避免引用「第 N 个之后实体」的有效关系被误杀；
    // - 用 NFKC 规范化 + 小写折叠同形异码（如「⼯」U+2F2F vs「工」U+5DE5），并回填规范名。
    const allEntities: ExtractionResult['entities'] = [];
    /** 规范化 key → 实体规范名 */
    const canonical = new Map<string, string>();

    for (const e of parsed.entities ?? []) {
      const name = (e.name ?? '').trim();
      if (!name || isNoiseEntityName(name, documentTitle)) continue;
      const key = entityKey(name);
      if (canonical.has(key)) continue; // 同形异码去重
      canonical.set(key, name);
      allEntities.push({
        name,
        type: normalizeEntityType(e.type),
        description: (e.description ?? '').trim(),
        aliases: (e.aliases ?? [])
          .map((a) => String(a).trim())
          .filter((a) => Boolean(a) && !isNoiseEntityName(a, documentTitle)),
      });
    }

    if (knownEntities) {
      for (const name of knownEntities) {
        if (isNoiseEntityName(name, documentTitle)) continue;
        const key = entityKey(name);
        if (!canonical.has(key)) canonical.set(key, name);
      }
    }

    // ② 关系用全量有效池校验，按「具体语义优先 + 权重降序」排序后截取上限，
    //    避免泛化 RELATED_TO 挤占具体语义关系名额。
    const candidateRelations: ExtractionResult['relations'] = [];
    const seenRel = new Set<string>();
    for (const r of parsed.relations ?? []) {
      const source = canonical.get(entityKey(r.source ?? ''));
      const target = canonical.get(entityKey(r.target ?? ''));
      if (!source || !target) continue;
      const relation = normalizeRelationType(r.relation ?? r.type);
      const dedupeKey = `${source}|${target}|${relation}`;
      if (seenRel.has(dedupeKey)) continue;
      seenRel.add(dedupeKey);
      candidateRelations.push({
        source,
        target,
        relation,
        weight: typeof r.weight === 'number' ? r.weight : 0.5,
      });
    }

    candidateRelations.sort((a, b) => {
      const aSpecific = a.relation === 'RELATED_TO' ? 0 : 1;
      const bSpecific = b.relation === 'RELATED_TO' ? 0 : 1;
      if (aSpecific !== bSpecific) return bSpecific - aSpecific;
      return (b.weight ?? 0.5) - (a.weight ?? 0.5);
    });
    const relations = candidateRelations.slice(0, this.maxRelations);

    // ③ 实体写入上限仍生效，但被保留关系引用到的实体**必须补回来**，
    //    否则 Neo4j 侧 MATCH 不到节点，关系会静默写不进去。
    const referenced = new Set<string>();
    for (const r of relations) {
      referenced.add(r.source);
      referenced.add(r.target);
    }
    const entities = allEntities.filter(
      (e, i) => i < this.maxEntities || referenced.has(e.name),
    );

    return { entities, relations };
  }

}
