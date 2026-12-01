import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  DEV_SECRET_DEFAULTS,
  getJwtAccessSecret,
  getJwtRefreshSecret,
  getShareAssetSecret,
  validateSecurityEnv,
} from './security-secrets.js';

function validProdEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    SHARE_ASSET_SECRET: 'c'.repeat(32),
    ...overrides,
  };
}

function fakeConfig(values: Record<string, string | undefined> = {}) {
  return {
    get: <T = string>(key: string, fallback?: T) =>
      (values[key] ?? fallback) as T,
  } as never;
}

describe('security-secrets', () => {
  describe('validateSecurityEnv (production)', () => {
    it('三把独立 ≥32 位密钥可通过且不产生告警', () => {
      const warn = vi.fn();
      expect(() => validateSecurityEnv(validProdEnv(), { warn })).not.toThrow();
      expect(warn).not.toHaveBeenCalled();
    });

    it('任一受管密钥缺失或为 dev 默认值时拒绝启动', () => {
      expect(() =>
        validateSecurityEnv(validProdEnv({ JWT_ACCESS_SECRET: undefined })),
      ).toThrow(/JWT_ACCESS_SECRET/);
      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            JWT_REFRESH_SECRET: DEV_SECRET_DEFAULTS.JWT_REFRESH_SECRET,
          }),
        ),
      ).toThrow(/JWT_REFRESH_SECRET/);
      expect(() =>
        validateSecurityEnv(validProdEnv({ SHARE_ASSET_SECRET: '   ' })),
      ).toThrow(/SHARE_ASSET_SECRET/);
    });

    it('密钥长度不足 32 字符时拒绝启动', () => {
      expect(() =>
        validateSecurityEnv(validProdEnv({ SHARE_ASSET_SECRET: 'short-key-123' })),
      ).toThrow(/SHARE_ASSET_SECRET/);
    });

    it('密钥两两重复复用时拒绝启动', () => {
      const same = 'x'.repeat(36);
      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            JWT_ACCESS_SECRET: same,
            JWT_REFRESH_SECRET: same,
          }),
        ),
      ).toThrow(/JWT_ACCESS_SECRET 与 JWT_REFRESH_SECRET/);
      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            JWT_ACCESS_SECRET: same,
            SHARE_ASSET_SECRET: same,
          }),
        ),
      ).toThrow(/JWT_ACCESS_SECRET 与 SHARE_ASSET_SECRET/);
    });

    it('启用 Langfuse 且开启用户 ID 哈希时禁止默认盐值', () => {
      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            LANGFUSE_PUBLIC_KEY: 'pk-lf-123',
            LANGFUSE_SECRET_KEY: 'sk-lf-123',
            LANGFUSE_TRACE_ID_SALT: 'change-me-in-production',
          }),
        ),
      ).toThrow(/LANGFUSE_TRACE_ID_SALT/);

      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            LANGFUSE_PUBLIC_KEY: 'pk-lf-123',
            LANGFUSE_SECRET_KEY: 'sk-lf-123',
            LANGFUSE_TRACE_ID_SALT: 'knowledge-hub-trace-v1',
          }),
        ),
      ).toThrow(/LANGFUSE_TRACE_ID_SALT/);

      // 关闭用户 ID 哈希或提供独立盐值时可通过
      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            LANGFUSE_PUBLIC_KEY: 'pk-lf-123',
            LANGFUSE_SECRET_KEY: 'sk-lf-123',
            LANGFUSE_HASH_USER_ID: 'false',
          }),
        ),
      ).not.toThrow();

      expect(() =>
        validateSecurityEnv(
          validProdEnv({
            LANGFUSE_PUBLIC_KEY: 'pk-lf-123',
            LANGFUSE_SECRET_KEY: 'sk-lf-123',
            LANGFUSE_TRACE_ID_SALT: 'custom-corp-salt-2026',
          }),
        ),
      ).not.toThrow();
    });
  });

  describe('validateSecurityEnv (non-production)', () => {
    it('缺失密钥时不阻断启动，但打印不含明文的 WARN 告警', () => {
      const warn = vi.fn();
      expect(() =>
        validateSecurityEnv({ NODE_ENV: 'development' }, { warn }),
      ).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      const msg = String(warn.mock.calls[0][0]);
      expect(msg).toContain('JWT_ACCESS_SECRET');
      expect(msg).toContain('SHARE_ASSET_SECRET');
      expect(msg).not.toContain(DEV_SECRET_DEFAULTS.JWT_ACCESS_SECRET);
    });

    it('密钥复用时不阻断启动，但触发复用告警且不泄露密钥明文', () => {
      const warn = vi.fn();
      const leaked = 'super-sensitive-dev-secret-value-123456';
      expect(() =>
        validateSecurityEnv(
          {
            NODE_ENV: 'development',
            JWT_ACCESS_SECRET: leaked,
            JWT_REFRESH_SECRET: 'y'.repeat(32),
            SHARE_ASSET_SECRET: leaked,
          },
          { warn },
        ),
      ).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      const msg = String(warn.mock.calls[0][0]);
      expect(msg).toContain('JWT_ACCESS_SECRET 与 SHARE_ASSET_SECRET');
      expect(msg).not.toContain(leaked);
    });
  });

  describe('secret getters', () => {
    it('getShareAssetSecret 在只配 JWT_ACCESS_SECRET 时绝不回退 JWT 密钥', () => {
      const devCfg = fakeConfig({
        NODE_ENV: 'development',
        JWT_ACCESS_SECRET: 'jwt-only-secret-value',
      });
      expect(getShareAssetSecret(devCfg)).toBe(
        DEV_SECRET_DEFAULTS.SHARE_ASSET_SECRET,
      );
      expect(getShareAssetSecret(devCfg)).not.toBe('jwt-only-secret-value');

      const prodCfg = fakeConfig({
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
      });
      expect(() => getShareAssetSecret(prodCfg)).toThrow(
        ServiceUnavailableException,
      );
    });

    it('JWT 密钥读取器在生产环境缺配置时抛 503，非生产回退独立默认值', () => {
      const devCfg = fakeConfig({ NODE_ENV: 'test' });
      expect(getJwtAccessSecret(devCfg)).toBe(
        DEV_SECRET_DEFAULTS.JWT_ACCESS_SECRET,
      );
      expect(getJwtRefreshSecret(devCfg)).toBe(
        DEV_SECRET_DEFAULTS.JWT_REFRESH_SECRET,
      );

      const prodCfg = fakeConfig({ NODE_ENV: 'production' });
      expect(() => getJwtAccessSecret(prodCfg)).toThrow(
        ServiceUnavailableException,
      );
      expect(() => getJwtRefreshSecret(prodCfg)).toThrow(
        ServiceUnavailableException,
      );
    });
  });
});

