import type {
  BaseCallbackHandler,
  CallbackHandlerMethods,
} from '@langchain/core/callbacks/base';
import { ChatOpenAI } from '@langchain/openai';

/** LLM 调用用途，对应不同的默认温度、超时与可选分用途模型变量 */
export type LlmPurpose =
  | 'chat'
  | 'route'
  | 'rewrite'
  | 'compress'
  | 'memory'
  | 'kg_extract'
  | 'judge';

/** 兼容 Nest ConfigService 与测试夹具的配置读取接口 */
export type ConfigGetter = {
  get: <T = string>(key: string, defaultValue?: T) => T | undefined;
};

export type LlmCallbackItem = BaseCallbackHandler | CallbackHandlerMethods;

export type ChatModelOverrides = {
  model?: string;
  temperature?: number;
  timeout?: number;
  maxRetries?: number;
  streaming?: boolean;
  streamUsage?: boolean;
  useResponsesApi?: boolean;
  modelKwargs?: Record<string, unknown>;
  fallbackEmbeddingBaseUrl?: boolean;
  callbacks?: LlmCallbackItem[];
};

export const DEFAULT_LLM_BASE_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1';
export const DEFAULT_LLM_MODEL = 'qwen3.8-flash';

/** 按用途覆盖模型名称的可选环境变量（未配置时自动回退 LLM_MODEL） */
export const PURPOSE_MODEL_ENV: Record<LlmPurpose, string> = {
  chat: 'LLM_CHAT_MODEL',
  route: 'LLM_ROUTE_MODEL',
  rewrite: 'LLM_REWRITE_MODEL',
  compress: 'LLM_COMPRESS_MODEL',
  memory: 'LLM_MEMORY_MODEL',
  kg_extract: 'LLM_KG_MODEL',
  judge: 'EVAL_JUDGE_MODEL',
};

type PurposeDefaults = {
  temperature: number;
  timeoutEnv: string;
  defaultTimeout: number;
  streaming?: boolean;
  useResponsesApi?: boolean;
  fallbackEmbeddingBaseUrl?: boolean;
};

const PURPOSE_DEFAULTS: Record<LlmPurpose, PurposeDefaults> = {
  chat: {
    temperature: 0.2,
    timeoutEnv: 'AI_CHAT_TIMEOUT_MS',
    defaultTimeout: 60000,
  },
  route: {
    temperature: 0,
    timeoutEnv: 'AI_QUERY_REWRITE_TIMEOUT_MS',
    defaultTimeout: 15000,
    streaming: false,
    useResponsesApi: false,
  },
  rewrite: {
    temperature: 0,
    timeoutEnv: 'AI_QUERY_REWRITE_TIMEOUT_MS',
    defaultTimeout: 15000,
    streaming: false,
    useResponsesApi: false,
  },
  compress: {
    temperature: 0,
    timeoutEnv: 'AI_CHAT_TIMEOUT_MS',
    defaultTimeout: 60000,
    useResponsesApi: false,
  },
  memory: {
    temperature: 0,
    timeoutEnv: 'AI_CHAT_TIMEOUT_MS',
    defaultTimeout: 60000,
    useResponsesApi: false,
  },
  kg_extract: {
    temperature: 0.1,
    timeoutEnv: 'KG_LLM_TIMEOUT_MS',
    defaultTimeout: 60000,
    fallbackEmbeddingBaseUrl: true,
  },
  judge: {
    temperature: 0,
    timeoutEnv: 'AI_QUERY_REWRITE_TIMEOUT_MS',
    defaultTimeout: 20000,
    useResponsesApi: false,
  },
};

function readConfigString(config: ConfigGetter, key: string): string {
  const value = config.get<string>(key);
  return typeof value === 'string' ? value.trim() : '';
}

/** 从普通键值对象（如 process.env）构造 ConfigGetter */
export function configGetterFromEnv(
  env: Record<string, string | undefined>,
): ConfigGetter {
  return {
    get<T = string>(key: string, defaultValue?: T): T | undefined {
      const raw = env[key];
      return raw === undefined || raw === ''
        ? defaultValue
        : (raw as unknown as T);
    },
  };
}

/** API Key 回退链：LLM_API_KEY → EMBEDDING_API_KEY → OPENAI_API_KEY */
export function resolveLlmApiKey(config: ConfigGetter): string {
  return (
    readConfigString(config, 'LLM_API_KEY') ||
    readConfigString(config, 'EMBEDDING_API_KEY') ||
    readConfigString(config, 'OPENAI_API_KEY')
  );
}

/** Base URL 解析：优先 LLM_BASE_URL，按需回退 EMBEDDING_BASE_URL 与默认值 */
export function resolveLlmBaseUrl(
  config: ConfigGetter,
  fallbackEmbeddingBaseUrl = false,
): string {
  return (
    readConfigString(config, 'LLM_BASE_URL') ||
    (fallbackEmbeddingBaseUrl
      ? readConfigString(config, 'EMBEDDING_BASE_URL')
      : '') ||
    DEFAULT_LLM_BASE_URL
  );
}

/** 模型名解析：显式覆盖 → 分用途变量 → LLM_MODEL → 默认模型 */
export function resolveLlmModel(
  config: ConfigGetter,
  purpose: LlmPurpose,
  overrideModel?: string,
): string {
  const explicit = overrideModel?.trim();
  if (explicit) return explicit;
  return (
    readConfigString(config, PURPOSE_MODEL_ENV[purpose]) ||
    readConfigString(config, 'LLM_MODEL') ||
    DEFAULT_LLM_MODEL
  );
}

/** 解析正数配置，无效或非正数时回退默认值 */
export function resolvePositiveNumber(raw: unknown, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** 创建统一配置的 ChatOpenAI 实例；未配置任何可用 API Key 时返回 null */
export function createChatOpenAI(
  config: ConfigGetter,
  purpose: LlmPurpose,
  overrides?: ChatModelOverrides,
): ChatOpenAI | null {
  const apiKey = resolveLlmApiKey(config);
  if (!apiKey) return null;

  const defaults = PURPOSE_DEFAULTS[purpose];
  const baseURL = resolveLlmBaseUrl(
    config,
    overrides?.fallbackEmbeddingBaseUrl ?? defaults.fallbackEmbeddingBaseUrl,
  );
  const model = resolveLlmModel(config, purpose, overrides?.model);
  const temperature = overrides?.temperature ?? defaults.temperature;
  const timeout =
    overrides?.timeout ??
    resolvePositiveNumber(
      config.get(defaults.timeoutEnv),
      defaults.defaultTimeout,
    );
  const maxRetries = overrides?.maxRetries ?? 0;
  const streaming = overrides?.streaming ?? defaults.streaming;
  const streamUsage = overrides?.streamUsage;
  const useResponsesApi =
    overrides?.useResponsesApi ?? defaults.useResponsesApi;
  const modelKwargs = overrides?.modelKwargs;

  const options: NonNullable<ConstructorParameters<typeof ChatOpenAI>[0]> = {
    apiKey,
    model,
    temperature,
    timeout,
    maxRetries,
    configuration: { baseURL },
  };
  if (streaming !== undefined) options.streaming = streaming;
  if (streamUsage !== undefined) options.streamUsage = streamUsage;
  if (useResponsesApi !== undefined) {
    options.useResponsesApi = useResponsesApi;
  }
  if (modelKwargs !== undefined) options.modelKwargs = modelKwargs;
  if (overrides?.callbacks?.length) options.callbacks = overrides.callbacks;

  return new ChatOpenAI(options);
}

