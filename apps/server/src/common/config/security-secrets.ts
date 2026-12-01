import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

/** 生产环境密钥最小长度（字符数） */
export const MIN_PRODUCTION_SECRET_LENGTH = 32;

/** 非生产环境本地开发默认密钥（禁止用于生产，且各用途严格隔离） */
export const DEV_SECRET_DEFAULTS = {
  JWT_ACCESS_SECRET: 'dev-access-secret',
  JWT_REFRESH_SECRET: 'dev-refresh-secret',
  SHARE_ASSET_SECRET: 'dev-share-asset-secret',
} as const;

export type ManagedSecretKey = keyof typeof DEV_SECRET_DEFAULTS;

const MANAGED_SECRET_KEYS: readonly ManagedSecretKey[] = [
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'SHARE_ASSET_SECRET',
];

/** 不允许在生产环境启用的 Langfuse 已知默认哈希盐 */
export const WEAK_LANGFUSE_SALTS = new Set([
  'change-me-in-production',
  'knowledge-hub-trace-v1',
]);

function readEnvString(env: Record<string, unknown>, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function isProduction(config?: ConfigService): boolean {
  const raw = config?.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
  return typeof raw === 'string' && raw.trim() === 'production';
}

function readSecret(
  config: ConfigService,
  key: ManagedSecretKey,
  label: string,
): string {
  const raw = config.get<string>(key);
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value) return value;
  if (isProduction(config)) {
    throw new ServiceUnavailableException(`${label}（${key}）未配置`);
  }
  return DEV_SECRET_DEFAULTS[key];
}

/** 获取 Access Token 签名密钥（生产环境缺失时拒绝回退默认串） */
export function getJwtAccessSecret(config: ConfigService): string {
  return readSecret(config, 'JWT_ACCESS_SECRET', 'JWT Access 密钥');
}

/** 获取 Refresh Token 签名密钥（与 Access 密钥严格独立） */
export function getJwtRefreshSecret(config: ConfigService): string {
  return readSecret(config, 'JWT_REFRESH_SECRET', 'JWT Refresh 密钥');
}

/** 获取外发分享资源 HMAC 签名密钥（禁止回退 JWT_ACCESS_SECRET） */
export function getShareAssetSecret(config: ConfigService): string {
  return readSecret(config, 'SHARE_ASSET_SECRET', '分享资源签名密钥');
}

/**
 * 启动期安全密钥校验：
 * - 生产环境：必须显式配置三把独立密钥、长度 ≥ 32 且互不相同；启用 Langfuse 哈希时盐值不得为默认串；
 * - 非生产环境：允许开发默认值零配置启动，仅打印告警（不输出密钥明文）。
 */
export function validateSecurityEnv(
  env: Record<string, unknown>,
  logger?: Pick<Logger, 'warn'>,
): void {
  const prod = readEnvString(env, 'NODE_ENV') === 'production';

  const weakKeys: ManagedSecretKey[] = [];
  const shortKeys: ManagedSecretKey[] = [];
  const resolvedValues = new Map<ManagedSecretKey, string>();

  for (const key of MANAGED_SECRET_KEYS) {
    const value = readEnvString(env, key);
    if (value) {
      resolvedValues.set(key, value);
    }
    if (!value || value === DEV_SECRET_DEFAULTS[key]) {
      weakKeys.push(key);
    } else if (value.length < MIN_PRODUCTION_SECRET_LENGTH) {
      shortKeys.push(key);
    }
  }

  const duplicatePairs: string[] = [];
  for (let i = 0; i < MANAGED_SECRET_KEYS.length; i += 1) {
    for (let j = i + 1; j < MANAGED_SECRET_KEYS.length; j += 1) {
      const keyA = MANAGED_SECRET_KEYS[i];
      const keyB = MANAGED_SECRET_KEYS[j];
      const valA = resolvedValues.get(keyA);
      const valB = resolvedValues.get(keyB);
      if (valA && valB && valA === valB) {
        duplicatePairs.push(`${keyA} 与 ${keyB}`);
      }
    }
  }

  const langfuseEnabled = Boolean(
    readEnvString(env, 'LANGFUSE_PUBLIC_KEY') &&
    readEnvString(env, 'LANGFUSE_SECRET_KEY'),
  );
  const hashUserId = readEnvString(env, 'LANGFUSE_HASH_USER_ID') !== 'false';
  const langfuseSalt = readEnvString(env, 'LANGFUSE_TRACE_ID_SALT');
  const langfuseSaltWeak =
    langfuseEnabled &&
    hashUserId &&
    (!langfuseSalt || WEAK_LANGFUSE_SALTS.has(langfuseSalt));

  if (prod) {
    const errors: string[] = [];
    if (weakKeys.length) {
      errors.push(`缺失或仍使用默认密钥：${weakKeys.join('、')}`);
    }
    if (shortKeys.length) {
      errors.push(
        `密钥长度不足 ${MIN_PRODUCTION_SECRET_LENGTH} 字符：${shortKeys.join('、')}`,
      );
    }
    if (duplicatePairs.length) {
      errors.push(`禁止复用相同密钥：${duplicatePairs.join('、')}`);
    }
    if (langfuseSaltWeak) {
      errors.push(
        '已启用 Langfuse 用户 ID 哈希，LANGFUSE_TRACE_ID_SALT 不得为空或使用默认值',
      );
    }
    if (errors.length) {
      throw new Error(
        `生产环境安全配置校验失败，应用拒绝启动：${errors.join('；')}`,
      );
    }
    return;
  }

  if (weakKeys.length) {
    logger?.warn(
      `未配置独立密钥 ${weakKeys.join('、')}，正在使用仅限本地开发的默认值（生产环境会拒绝启动）`,
    );
  }
  if (duplicatePairs.length) {
    logger?.warn(
      `检测到密钥复用（${duplicatePairs.join('、')}），各用途应使用独立密钥（生产环境会拒绝启动）`,
    );
  }
  if (langfuseSaltWeak) {
    logger?.warn(
      '已启用 Langfuse 用户 ID 哈希，建议配置独立的 LANGFUSE_TRACE_ID_SALT（生产环境禁止使用默认值）',
    );
  }
}

const securityLogger = new Logger('SecurityConfig');

/** 供 ConfigModule.forRoot({ validate }) 使用的环境变量校验适配器 */
export function validateSecurityConfig(
  config: Record<string, unknown>,
): Record<string, unknown> {
  validateSecurityEnv(config, securityLogger);
  return config;
}

