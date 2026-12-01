import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { RagModule } from '../rag/rag.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { KgModule } from '../kg/kg.module.js';
import { AiChatService } from './ai-chat.service.js';
import { AiStreamService } from './ai-stream.service.js';
import { ChatSessionService } from './chat-session.service.js';
import { ChatShortMemoryService } from './chat-short-memory.service.js';
import { ChatLongMemoryService } from './chat-long-memory.service.js';
import { ChatMemoryMirrorService } from './chat-memory-mirror.service.js';
import { ChatQueryRewriteService } from './chat-query-rewrite.service.js';
import { ChatHistoryCompressor } from './chat-history-compressor.service.js';
import { WebSearchService } from './web-search.service.js';
import { LlmUsageService } from './llm-usage.service.js';
import { AiController } from './ai.controller.js';

/**
 * AI 对话模块（对话 + 会话持久化 + 流式 + 双层记忆 + Agentic RAG + 用量与限流）
 *
 * rerank 精排内聚在 RagModule
 * （检索链路组件），本模块承载意图路由、检索评估/改写、Agent 工具编排
 * 与会话/消息持久化、短期/长期记忆；流式版经 UI Message Stream 协议输出，
 * web_search 工具无 Key 时自动降级为纯知识库问答。
 *
 * 短期记忆复用全局薄封装的 RedisService（RedisModule 非全局，需显式导入）。
 * ChatMemoryMirrorService 默认关闭（CHAT_MEMORY_MIRROR_ENABLED），
 * 关闭时不产生任何写入。
 */
@Module({
  imports: [RagModule, KgModule, RedisModule, AuthModule],
  controllers: [AiController],
  providers: [
    AiChatService,
    AiStreamService,
    ChatSessionService,
    ChatShortMemoryService,
    ChatLongMemoryService,
    ChatMemoryMirrorService,
    ChatQueryRewriteService,
    ChatHistoryCompressor,
    WebSearchService,
    LlmUsageService,
  ],
})
export class AiModule {}
