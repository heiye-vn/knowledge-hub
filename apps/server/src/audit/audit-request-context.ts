import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request } from 'express';

export interface AuditRequestMeta {
  ip: string | null;
  userAgent: string | null;
}

const auditRequestStorage = new AsyncLocalStorage<AuditRequestMeta>();

/** 在 AsyncLocalStorage 上下文中执行请求，供审计写入自动关联 IP 与客户端信息 */
export function runWithAuditRequestContext<T>(
  meta: AuditRequestMeta,
  fn: () => T,
): T {
  return auditRequestStorage.run(meta, fn);
}

/** 读取当前请求绑定的客户端元信息（后台任务或非 HTTP 链路返回 undefined） */
export function getAuditRequestContext(): AuditRequestMeta | undefined {
  return auditRequestStorage.getStore();
}

/** 归一化客户端 IP：处理代理头、IPv4-mapped IPv6（::ffff:x.x.x.x）并限制长度 */
export function normalizeClientIp(raw?: string | null): string | null {
  if (!raw) return null;
  const first = raw
    .split(',')[0]
    ?.trim()
    .replace(/^::ffff:/i, '');
  if (!first) return null;
  if (first === '::1') return '127.0.0.1';
  return first.slice(0, 64);
}

/** 截断 User-Agent 至列宽上限并去除控制字符 */
export function normalizeUserAgent(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\r\n\0]+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 500);
}

/** 从 Express Request 提取客户端 IP 与 User-Agent */
export function extractAuditRequestMeta(
  req: Pick<Request, 'headers' | 'ip' | 'socket'>,
): AuditRequestMeta {
  const forwarded = req.headers['x-forwarded-for'];
  const forwardedStr = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const realIp = req.headers['x-real-ip'];
  const realIpStr = Array.isArray(realIp) ? realIp[0] : realIp;
  const rawIp =
    forwardedStr || realIpStr || req.ip || req.socket?.remoteAddress || null;

  const rawUa = req.headers['user-agent'];
  const uaStr = Array.isArray(rawUa) ? rawUa[0] : rawUa;

  return {
    ip: normalizeClientIp(rawIp),
    userAgent: normalizeUserAgent(uaStr),
  };
}

/** 将常见 User-Agent 提炼为「系统 / 浏览器」可读摘要，供 CSV 导出使用 */
export function formatUserAgentSummary(ua?: string | null): string {
  if (!ua?.trim()) return '-';
  const text = ua.trim();

  let os = '未知系统';
  if (/Windows NT 10\.0/i.test(text)) os = 'Windows';
  else if (/Windows NT 6\.3/i.test(text)) os = 'Windows 8.1';
  else if (/Windows NT 6\.1/i.test(text)) os = 'Windows 7';
  else if (/Windows/i.test(text)) os = 'Windows';
  else if (/iPhone|iPad|iPod/i.test(text)) os = 'iOS';
  else if (/Android/i.test(text)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(text)) os = 'macOS';
  else if (/Linux/i.test(text)) os = 'Linux';

  let browser = '未知客户端';
  const edge = text.match(/Edg(?:A|iOS)?\/(\d+)/i);
  const chrome = text.match(/(?:Chrome|CriOS)\/(\d+)/i);
  const firefox = text.match(/(?:Firefox|FxiOS)\/(\d+)/i);
  const safari = text.match(/Version\/(\d+).*Safari/i);
  const curl = text.match(/curl\/([\d.]+)/i);
  const postman = text.match(/PostmanRuntime\/([\d.]+)/i);
  const apifox = text.match(/Apifox\/([\d.]+)/i);

  if (edge) browser = `Edge ${edge[1]}`;
  else if (chrome) browser = `Chrome ${chrome[1]}`;
  else if (firefox) browser = `Firefox ${firefox[1]}`;
  else if (safari) browser = `Safari ${safari[1]}`;
  else if (apifox) browser = `Apifox ${apifox[1]}`;
  else if (postman) browser = `Postman ${postman[1]}`;
  else if (curl) browser = `curl ${curl[1]}`;
  else if (/node|undici|axios/i.test(text)) browser = 'API 客户端';

  if (os === '未知系统' && browser !== '未知客户端') return browser;
  if (os !== '未知系统' && browser === '未知客户端') return os;
  if (os === '未知系统' && browser === '未知客户端') return text.slice(0, 60);
  return `${os} / ${browser}`;
}
