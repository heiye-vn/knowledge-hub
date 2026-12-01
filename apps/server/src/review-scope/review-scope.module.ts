import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReviewScopeEntity } from './entities/review-scope.entity.js';
import { ReviewScopeService } from './review-scope.service.js';

/**
 * 审核范围模块（独立轻量模块，零循环依赖，供 UserModule 与 DocumentModule 共用）
 */
@Module({
  imports: [TypeOrmModule.forFeature([ReviewScopeEntity])],
  providers: [ReviewScopeService],
  exports: [ReviewScopeService],
})
export class ReviewScopeModule {}

