import { AsyncLocalStorage } from 'node:async_hooks';

/** 当前请求链路关联的 LLM 用量归属上下文 */
export type LlmUsageContext = {
  userId?: string;
  sessionId?: string;
};

const usageStorage = new AsyncLocalStorage<LlmUsageContext>();

/** 在 AsyncLocalStorage 上下文中执行，供底层模型回调自动关联用户与会话 */
export function runWithLlmUsageContext<T>(
  ctx: LlmUsageContext,
  run: () => T,
): T {
  return usageStorage.run(ctx, run);
}

/** 读取当前异步链路上的 LLM 用量归属上下文 */
export function getLlmUsageContext(): LlmUsageContext | undefined {
  return usageStorage.getStore();
}

