import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
} from 'typeorm';
import { bigintTransformer } from '../../common/transformers/bigint.transformer.js';

/** 审核范围维度：1 = 团队，2 = 文档分类 */
export enum ReviewScopeType {
  Team = 1,
  Category = 2,
}

/**
 * 审核范围实体（kh_review_scope）
 *
 * 为 ROLE_REVIEWER 绑定其负责审核的团队或分类（二选一或组合，命中其一即允许审核）。
 */
@Entity('kh_review_scope')
export class ReviewScopeEntity {
  /** 雪花 ID */
  @PrimaryColumn({ type: 'bigint', transformer: bigintTransformer })
  id: string;

  /** 审核员用户 ID → kh_user.id */
  @Column({
    name: 'user_id',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  userId: string;

  /** 范围类型：1 = 团队，2 = 分类 */
  @Column({ name: 'scope_type', type: 'smallint' })
  scopeType: ReviewScopeType;

  /** 目标团队 ID 或分类 ID */
  @Column({
    name: 'scope_id',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  scopeId: string;

  /** 是否向下包含子团队 / 子分类 */
  @Column({ name: 'include_children', type: 'boolean', default: true })
  includeChildren: boolean;

  /** 配置人 ID */
  @Column({
    name: 'create_by',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  createBy?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

