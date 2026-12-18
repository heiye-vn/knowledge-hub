import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { NotificationEntity } from './notification.entity.js';

/** 单个用户允许同时保持的最大 SSE 连接数（兼顾多标签页与连接数防护） */
const MAX_CONNECTIONS_PER_USER = 5;

/** 心跳注释帧间隔，防止代理/负载均衡在空闲期主动断开长连接 */
const HEARTBEAT_INTERVAL_MS = 25_000;

export type NotificationStreamPayload =
  | { event: 'snapshot'; data: { unreadCount: number } }
  | { event: 'notification'; data: { notification: NotificationEntity } }
  | { event: 'unread'; data: { unreadCount: number } };

/**
 * 站内通知 SSE 推送中心：
 * - 按 userId 维护活跃长连接集合，连接建立时立刻下发未读数快照（snapshot），
 *   避免断线重连窗口丢计数；
 * - 写入新通知时实时推送 notification 事件，已读状态变更时推送 unread 事件，
 *   多标签页之间也能即时同步角标；
 * - 推送写入失败只清理死连接，绝不反向影响业务写入。
 */
@Injectable()
export class NotificationStreamService implements OnModuleDestroy {
  private readonly clients = new Map<string, Set<Response>>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  connect(
    userId: string,
    req: Pick<Request, 'on'>,
    res: Pick<Response, 'setHeader' | 'flushHeaders' | 'write' | 'end' | 'on'> & {
      writableEnded?: boolean;
    },
    initialUnreadCount: number,
  ): void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const response = res as Response;
    let userSet = this.clients.get(userId);
    if (!userSet) {
      userSet = new Set<Response>();
      this.clients.set(userId, userSet);
    }

    // 超出单用户连接上限时淘汰最早建立的连接，避免僵尸标签页耗尽句柄
    while (userSet.size >= MAX_CONNECTIONS_PER_USER) {
      const oldest = userSet.values().next().value as Response | undefined;
      if (!oldest) break;
      userSet.delete(oldest);
      try {
        oldest.end();
      } catch {
        // 忽略已断开连接的收尾异常
      }
    }

    userSet.add(response);
    this.ensureHeartbeat();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      this.removeClient(userId, response);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);

    this.writeFrame(userId, response, {
      event: 'snapshot',
      data: { unreadCount: initialUnreadCount },
    });
  }

  hasSubscribers(userId: string): boolean {
    const set = this.clients.get(userId);
    return Boolean(set && set.size > 0);
  }

  emitNotification(userId: string, notification: NotificationEntity): void {
    this.emit(userId, {
      event: 'notification',
      data: { notification },
    });
  }

  emitUnreadCount(userId: string, unreadCount: number): void {
    this.emit(userId, {
      event: 'unread',
      data: { unreadCount },
    });
  }

  onModuleDestroy(): void {
    this.stopHeartbeat();
    for (const userSet of this.clients.values()) {
      for (const res of userSet) {
        try {
          if (!res.writableEnded) res.end();
        } catch {
          // 忽略停机收尾异常
        }
      }
    }
    this.clients.clear();
  }

  private emit(userId: string, payload: NotificationStreamPayload): void {
    const userSet = this.clients.get(userId);
    if (!userSet || userSet.size === 0) return;
    for (const res of [...userSet]) {
      this.writeFrame(userId, res, payload);
    }
  }

  private writeFrame(
    userId: string,
    res: Response,
    payload: NotificationStreamPayload,
  ): void {
    if (res.writableEnded) {
      this.removeClient(userId, res);
      return;
    }
    try {
      res.write(`event: ${payload.event}\ndata: ${JSON.stringify(payload.data)}\n\n`);
    } catch {
      this.removeClient(userId, res);
    }
  }

  private removeClient(userId: string, res: Response): void {
    const userSet = this.clients.get(userId);
    if (!userSet) return;
    userSet.delete(res);
    if (userSet.size === 0) {
      this.clients.delete(userId);
    }
    if (this.clients.size === 0) {
      this.stopHeartbeat();
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const [userId, userSet] of [...this.clients.entries()]) {
        for (const res of [...userSet]) {
          if (res.writableEnded) {
            this.removeClient(userId, res);
            continue;
          }
          try {
            res.write(': ping\n\n');
          } catch {
            this.removeClient(userId, res);
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
