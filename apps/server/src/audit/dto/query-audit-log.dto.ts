import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

/** 最近操作记录查询：条数 1–50，默认 10 */
export class QueryAuditLogDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

/** 管理员分页检索审计日志查询参数 */
export class PageAuditLogDto {
  /** 操作类型，如 admin_view_private / create / approve */
  @IsOptional()
  @IsString()
  action?: string;

  /** 操作人用户 ID */
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'actorId 必须为数字 ID' })
  actorId?: string;

  /** 目标对象 ID（如文档 ID） */
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'targetId 必须为数字 ID' })
  targetId?: string;

  /** 起始时间（ISO 8601） */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** 截止时间（ISO 8601） */
  @IsOptional()
  @IsDateString()
  to?: string;

  /** 页码，默认 1 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  /** 每页条数，1–100，默认 20 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}
