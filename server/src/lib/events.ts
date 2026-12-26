import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

export type DomainEventName =
  | 'import.progress'
  | 'po.updated'
  | 'risk.recalculated'
  | 'recommendation.created'
  | 'notification.created'
  | 'message.status_changed'
  | 'settings.updated'
  | 'erp.synced';

export interface DomainEvent {
  orgId: string;
  event: DomainEventName;
  data: Record<string, unknown>;
  timestamp: string;
}

interface StreamTicket {
  userId: string;
  orgId: string;
  expiresAt: number;
}

export class RealtimeEventHub {
  private readonly emitter = new EventEmitter();
  private readonly tickets = new Map<string, StreamTicket>();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  publish(orgId: string, event: DomainEventName, data: Record<string, unknown>): void {
    const payload: DomainEvent = {
      orgId,
      event,
      data,
      timestamp: new Date().toISOString(),
    };
    this.emitter.emit(`org:${orgId}`, payload);
  }

  subscribe(orgId: string, listener: (event: DomainEvent) => void): () => void {
    const channel = `org:${orgId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  issueTicket(userId: string, orgId: string, ttlMs = 30_000): string {
    this.cleanupExpiredTickets();
    const ticket = crypto.randomBytes(24).toString('base64url');
    this.tickets.set(ticket, {
      userId,
      orgId,
      expiresAt: Date.now() + ttlMs,
    });
    return ticket;
  }

  consumeTicket(ticket: string): { userId: string; orgId: string } | null {
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    this.tickets.delete(ticket);
    if (entry.expiresAt <= Date.now()) return null;
    return { userId: entry.userId, orgId: entry.orgId };
  }

  private cleanupExpiredTickets(): void {
    const now = Date.now();
    for (const [key, value] of this.tickets.entries()) {
      if (value.expiresAt <= now) {
        this.tickets.delete(key);
      }
    }
  }
}
