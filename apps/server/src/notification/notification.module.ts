import { Module } from '@nestjs/common';
import { NotificationController } from './notification.controller.js';
import { NotificationService } from './notification.service.js';
import { NotificationStreamService } from './notification-stream.service.js';

/** 站内通知：互动通知由文档模块写入，广播由管理端触发，SSE 实时推送到在线客户端 */
@Module({
  controllers: [NotificationController],
  providers: [NotificationService, NotificationStreamService],
  exports: [NotificationService],
})
export class NotificationModule {}
