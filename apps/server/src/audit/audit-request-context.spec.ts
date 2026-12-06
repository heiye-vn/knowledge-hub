import { describe, expect, it } from 'vitest';
import {
  extractAuditRequestMeta,
  formatUserAgentSummary,
  getAuditRequestContext,
  normalizeClientIp,
  runWithAuditRequestContext,
} from './audit-request-context.js';

describe('audit-request-context', () => {
  it('normalizeClientIp 正确解析代理链与 IPv4-mapped IPv6', () => {
    expect(normalizeClientIp('203.0.113.10, 10.0.0.1')).toBe('203.0.113.10');
    expect(normalizeClientIp('::ffff:192.168.1.25')).toBe('192.168.1.25');
    expect(normalizeClientIp('::1')).toBe('127.0.0.1');
    expect(normalizeClientIp('')).toBeNull();
  });

  it('extractAuditRequestMeta 优先取 x-forwarded-for 并清洗 user-agent', () => {
    const meta = extractAuditRequestMeta({
      headers: {
        'x-forwarded-for': '::ffff:10.20.30.40, 172.16.0.1',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)\r\nChrome/131.0.0.0',
      },
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' } as never,
    });

    expect(meta).toEqual({
      ip: '10.20.30.40',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
    });
  });

  it('runWithAuditRequestContext 在异步链路中透传上下文', async () => {
    expect(getAuditRequestContext()).toBeUndefined();
    const seen = await runWithAuditRequestContext(
      { ip: '198.51.100.2', userAgent: 'Mozilla/5.0 Chrome/131.0.0.0' },
      async () => {
        await Promise.resolve();
        return getAuditRequestContext();
      },
    );
    expect(seen).toEqual({
      ip: '198.51.100.2',
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
    });
    expect(getAuditRequestContext()).toBeUndefined();
  });

  it('formatUserAgentSummary 识别常见系统与浏览器', () => {
    expect(
      formatUserAgentSummary(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('Windows / Edge 131');
    expect(
      formatUserAgentSummary(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      ),
    ).toBe('macOS / Safari 17');
    expect(formatUserAgentSummary('curl/8.4.0')).toBe('curl 8.4.0');
    expect(formatUserAgentSummary(null)).toBe('-');
  });
});
