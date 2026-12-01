import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ChatOpenAI } from '@langchain/openai';
import {
  createChatOpenAI,
  resolveLlmApiKey,
  resolveLlmModel,
  type ChatModelOverrides,
  type LlmCallbackItem,
  type LlmPurpose,
} from './model-config.js';

export type LlmCallbackProvider = (meta: {
  purpose: LlmPurpose;
  model: string;
}) => LlmCallbackItem | LlmCallbackItem[] | undefined;

/**
 * 统一 Chat 模型工厂（全局单例）。
 *
 * 集中管理分用途模型选择、超时重试默认参数，以及跨模块统一的
 * LangChain 回调挂接扩展点（如 Token 记账）。
 */
@Injectable()
export class LlmFactory {
  private readonly callbackProviders: LlmCallbackProvider[] = [];

  constructor(private readonly config: ConfigService) {}

  /** 注册全局模型调用回调提供者（如用量采集回调） */
  registerCallbackProvider(provider: LlmCallbackProvider): void {
    this.callbackProviders.push(provider);
  }

  /** 是否已配置可用的 LLM API Key */
  isConfigured(): boolean {
    return Boolean(resolveLlmApiKey(this.config));
  }

  /** 按用途创建统一配置的 ChatOpenAI 实例；无可用 Key 时返回 null */
  createChat(
    purpose: LlmPurpose,
    overrides?: ChatModelOverrides,
  ): ChatOpenAI | null {
    const model = resolveLlmModel(this.config, purpose, overrides?.model);
    const callbacks = this.collectCallbacks(purpose, model, overrides?.callbacks);
    return createChatOpenAI(this.config, purpose, {
      ...overrides,
      model,
      ...(callbacks.length ? { callbacks } : {}),
    });
  }

  private collectCallbacks(
    purpose: LlmPurpose,
    model: string,
    extra?: LlmCallbackItem[],
  ): LlmCallbackItem[] {
    const items: LlmCallbackItem[] = [];
    for (const provider of this.callbackProviders) {
      const provided = provider({ purpose, model });
      if (!provided) continue;
      if (Array.isArray(provided)) {
        items.push(...provided);
      } else {
        items.push(provided);
      }
    }
    if (extra?.length) {
      items.push(...extra);
    }
    return items;
  }
}
