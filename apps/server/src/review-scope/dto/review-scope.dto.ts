import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ReviewScopeType } from '../entities/review-scope.entity.js';

/** 单条审核范围规则 */
export class ReviewScopeItemDto {
  /** 范围维度：1 = 团队，2 = 文档分类 */
  @IsIn([ReviewScopeType.Team, ReviewScopeType.Category], {
    message: 'scopeType 必须为 1（团队）或 2（分类）',
  })
  scopeType: ReviewScopeType;

  /** 团队 ID 或分类 ID */
  @IsString()
  @Matches(/^\d+$/, { message: 'scopeId 必须为数字 ID' })
  scopeId: string;

  /** 是否向下包含子团队 / 子分类，默认 true */
  @IsOptional()
  @IsBoolean()
  includeChildren?: boolean;
}

/** 整体替换用户审核范围请求体 */
export class UpdateReviewScopesDto {
  /** 规则列表（传空数组表示清空该用户的审核范围） */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReviewScopeItemDto)
  items: ReviewScopeItemDto[];
}

