import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationStreamService } from './notification-stream.service.js';
import type { NotificationEntity } from './notification.entity.js';

function createMockConnection() {
  const req = new EventEmitter();
  const resEmitter = new EventEmitter();
  const headers = new Map<string, string>();
  const chunks: string[] = [];
  const res = {
    writableEnded: false,
    setHeader: vi.fn((k: string, v: string) => {
      headers.set(k.toLowerCase(), v);
    }),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: vi.fn(() => {
      res.writableEnded = true;
      resEmitter.emit('close');
    }),
    on: resEmitter.on.bind(resEmitter),
    emit: resEmitter.emit.bind(resEmitter),
  };
  return { req, res, headers, chunks };
}

describe('NotificationStreamService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('建连时设置 SSE 响应头并立即下发未读数 snapshot，断连后自动清理', () => {
    const service = new NotificationStreamService();
    const { req, res, headers, chunks } = createMockConnection();

    service.connect('100', req as never, res as never, 3);

    expect(headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(headers.get('x-accel-buffering')).toBe('no');
    expect(res.flushHeaders).toHaveBeenCalledTimes(1);
    expect(chunks).toEqual(['event: snapshot\ndata: {"unreadCount":3}\n\n']);
    expect(service.hasSubscribers('100')).toBe(true);

    req.emit('close');
    expect(service.hasSubscribers('100')).toBe(false);
    service.onModuleDestroy();
  });

  it('按 userId 精准推送 notification 与 unread 事件，不影响其他用户', () => {
    const service = new NotificationStreamService();
    const u1 = createMockConnection();
    const u2 = createMockConnection();

    service.connect('100', u1.req as never, u1.res as never, 0);
    service.connect('200', u2.req as never, u2.res as never, 1);

    const item = {
      id: '9001',
      userId: '100',
      type: 'system',
      title: '系统广播',
      content: '测试内容',
      isRead: false,
      createdAt: new Date('2026-12-18T00:00:00.000Z'),
    } as NotificationEntity;

    service.emitNotification('100', item);
    service.emitUnreadCount('100', 0);

    expect(u1.chunks).toHaveLength(3);
    expect(u1.chunks[1]).toContain('event: notification\n');
    expect(u1.chunks[1]).toContain('"id":"9001"');
    expect(u1.chunks[2]).toBe('event: unread\ndata: {"unreadCount":0}\n\n');
    expect(u2.chunks).toHaveLength(1);

    service.onModuleDestroy();
  });

  it('超出单用户连接上限（5）时淘汰最早连接，停机时统一关闭流', () => {
    const service = new NotificationStreamService();
    const conns = Array.from({ length: 6 }, () => createMockConnection());

    for (const c of conns) {
      service.connect('100', c.req as never, c.res as never, 0);
    }

    expect(conns[0].res.end).toHaveBeenCalledTimes(1);
    expect(conns[5].res.end).not.toHaveBeenCalled();

    service.onModuleDestroy();
    expect(conns[5].res.end).toHaveBeenCalledTimes(1);
    expect(service.hasSubscribers('100')).toBe(false);
  });

  it('定时发送心跳注释帧维持长连接', () => {
    vi.useFakeTimers();
    const service = new NotificationStreamService();
    const conn = createMockConnection();

    service.connect('100', conn.req as never, conn.res as never, 0);
    vi.advanceTimersByTime(25_000);

    expect(conn.chunks.at(-1)).toBe(': ping\n\n');
    service.onModuleDestroy();
  });
});
