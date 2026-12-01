import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { CallbackHandlerMethods } from '@langchain/core/callbacks/base';

const { ctorCalls } = vi.hoisted(() => ({
  ctorCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock('@langchain/openai', () => ({
  ChatOpenAI: class {
    constructor(opts: Record<string, unknown>) {
      ctorCalls.push(opts);
    }
  },
}));

import { LlmFactory } from './llm.factory.js';
import {
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  configGetterFromEnv,
  createChatOpenAI,
} from './model-config.js';

function fakeConfig(values: Record<string, string | undefined> = {}) {
  return {
    get: <T = string>(key: string, defaultValue?: T) =>
      (values[key] ?? defaultValue) as T,
  } as unknown as ConfigService;
}

describe('LlmFactory & model-config', () => {
  beforeEach(() => {
    ctorCalls.length = 0;
  });

  it('无可用 API Key 时返回 null 且 isConfigured 为 false', () => {
    const factory = new LlmFactory(fakeConfig());
    expect(factory.isConfigured()).toBe(false);
    expect(factory.createChat('chat')).toBeNull();
    expect(ctorCalls).toHaveLength(0);
  });

  it('API Key 按 LLM_API_KEY → EMBEDDING_API_KEY → OPENAI_API_KEY 顺序回退', () => {
    new LlmFactory(
      fakeConfig({
        LLM_API_KEY: 'llm-k',
        EMBEDDING_API_KEY: 'emb-k',
        OPENAI_API_KEY: 'oai-k',
      }),
    ).createChat('chat');
    expect(ctorCalls[0].apiKey).toBe('llm-k');

    new LlmFactory(
      fakeConfig({ EMBEDDING_API_KEY: 'emb-k', OPENAI_API_KEY: 'oai-k' }),
    ).createChat('chat');
    expect(ctorCalls[1].apiKey).toBe('emb-k');

    new LlmFactory(fakeConfig({ OPENAI_API_KEY: 'oai-k' })).createChat('chat');
    expect(ctorCalls[2].apiKey).toBe('oai-k');
  });

  it('支持按用途环境变量覆盖模型名，未配时回退 LLM_MODEL 与默认模型', () => {
    const factory = new LlmFactory(
      fakeConfig({
        LLM_API_KEY: 'k',
        LLM_MODEL: 'qwen-plus',
        LLM_REWRITE_MODEL: 'qwen-turbo',
      }),
    );

    factory.createChat('rewrite');
    expect(ctorCalls[0].model).toBe('qwen-turbo');
    expect(ctorCalls[0].temperature).toBe(0);
    expect(ctorCalls[0].streaming).toBe(false);
    expect(ctorCalls[0].useResponsesApi).toBe(false);

    factory.createChat('chat');
    expect(ctorCalls[1].model).toBe('qwen-plus');
    expect(ctorCalls[1].temperature).toBe(0.2);

    new LlmFactory(fakeConfig({ LLM_API_KEY: 'k' })).createChat('memory');
    expect(ctorCalls[2].model).toBe(DEFAULT_LLM_MODEL);
    expect(ctorCalls[2].configuration).toEqual({
      baseURL: DEFAULT_LLM_BASE_URL,
    });
  });

  it('kg_extract 支持回退 EMBEDDING_BASE_URL 与 KG_LLM_TIMEOUT_MS，且默认为 0.1 温度', () => {
    const factory = new LlmFactory(
      fakeConfig({
        EMBEDDING_API_KEY: 'emb-k',
        EMBEDDING_BASE_URL: 'https://internal.llm.local/v1',
        KG_LLM_TIMEOUT_MS: '45000',
      }),
    );

    factory.createChat('kg_extract');
    expect(ctorCalls[0]).toMatchObject({
      apiKey: 'emb-k',
      temperature: 0.1,
      timeout: 45000,
      maxRetries: 0,
      configuration: { baseURL: 'https://internal.llm.local/v1' },
    });
  });

  it('registerCallbackProvider 可自动注入回调并与 overrides.callbacks 合并；无回调时不传 callbacks', () => {
    const factory = new LlmFactory(fakeConfig({ LLM_API_KEY: 'k' }));
    factory.createChat('chat');
    expect('callbacks' in ctorCalls[0]).toBe(false);

    const cbA: CallbackHandlerMethods = { handleLLMEnd: vi.fn() };
    const cbB: CallbackHandlerMethods = { handleLLMStart: vi.fn() };
    const cbExtra: CallbackHandlerMethods = { handleLLMError: vi.fn() };

    const seenMeta: Array<{ purpose: string; model: string }> = [];
    factory.registerCallbackProvider((meta) => {
      seenMeta.push(meta);
      return cbA;
    });
    factory.registerCallbackProvider(() => [cbB]);

    factory.createChat('compress', { callbacks: [cbExtra] });
    expect(seenMeta).toEqual([
      { purpose: 'compress', model: DEFAULT_LLM_MODEL },
    ]);
    expect(ctorCalls[1].callbacks).toEqual([cbA, cbB, cbExtra]);
  });

  it('configGetterFromEnv 对空串回退到 EVAL_JUDGE_MODEL / 默认值', () => {
    const getter = configGetterFromEnv({
      LLM_API_KEY: 'k',
      LLM_BASE_URL: '',
      EVAL_JUDGE_MODEL: 'qwen-max',
    });
    createChatOpenAI(getter, 'judge');
    expect(ctorCalls[0]).toMatchObject({
      model: 'qwen-max',
      temperature: 0,
      timeout: 20000,
      configuration: { baseURL: DEFAULT_LLM_BASE_URL },
    });
  });
});

