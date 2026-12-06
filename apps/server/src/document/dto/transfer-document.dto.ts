import {
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** 管理员转移文档归属（离职交接 / 合规治理） */
export class TransferDocumentDto {
  /** 新作者用户 ID */
  @IsNotEmpty({ message: '目标作者不能为空' })
  @IsNumberString({}, { message: '目标作者 ID 必须为数字字符串' })
  @MaxLength(19)
  targetAuthorId!: string;

  /** 转移原因说明（写入审计日志） */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}
