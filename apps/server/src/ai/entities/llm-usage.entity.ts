import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';
import { bigintTransformer } from '../../common/transformers/bigint.transformer.js';

/**
 * LLM 调用 Token 用量流水（PostgreSQL kh_llm_usage）。
 *
 * 覆盖问答、路由、改写、摘要压缩、记忆分类与知识图谱抽取等全部模型调用，
 * 不建外键以便用户/会话删除后仍可审计统计历史成本。
 */
@Entity('kh_llm_usage')
export class LlmUsageEntity {
  /** 雪花 ID */
  @PrimaryColumn({ type: 'bigint', transformer: bigintTransformer })
  id: string;

  /** 触发调用的用户 ID（离线任务/后台建图可为空） */
  @Column({
    name: 'user_id',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  userId?: string | null;

  /** 关联会话 ID（可为空） */
  @Column({
    name: 'session_id',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  sessionId?: string | null;

  /** 调用用途：chat / route / rewrite / compress / memory / kg_extract / judge */
  @Column({ type: 'varchar', length: 32 })
  purpose: string;

  /** 实际调用模型名称 */
  @Column({ type: 'varchar', length: 100 })
  model: string;

  /** 输入 Token 数 */
  @Column({ name: 'prompt_tokens', type: 'int', default: 0 })
  promptTokens: number;

  /** 输出 Token 数 */
  @Column({ name: 'completion_tokens', type: 'int', default: 0 })
  completionTokens: number;

  /** 总 Token 数 */
  @Column({ name: 'total_tokens', type: 'int', default: 0 })
  totalTokens: number;

  /** 是否为未收到上游 usage_metadata 时的字符估算值 */
  @Column({ name: 'is_estimated', type: 'boolean', default: false })
  isEstimated: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

