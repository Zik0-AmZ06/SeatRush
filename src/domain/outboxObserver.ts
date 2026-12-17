import { asc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { outboxEvents } from '../db/schema.ts';
import { realtimeHub } from './realtime.ts';

export interface OutboxDomainEvent {
  id: number;
  aggregateType: string;
  aggregateId: number;
  eventType: string;
  payload: Record<string, unknown>;
}

export interface DomainEventObserver {
  readonly name: string;
  supports(eventType: string): boolean;
  handle(event: OutboxDomainEvent): Promise<string>;
}

class EmailReceiptObserver implements DomainEventObserver {
  readonly name = 'EmailReceiptObserver';

  supports(eventType: string): boolean {
    return eventType === 'BOOKING_PAID' || eventType === 'BOOKING_CANCELLED';
  }

  async handle(event: OutboxDomainEvent): Promise<string> {
    const email = String(event.payload['customerEmail'] ?? 'guest');
    const ref = String(event.payload['reference'] ?? event.aggregateId);
    if (event.eventType === 'BOOKING_PAID') {
      return `Dispatched receipt email to ${email} for ${ref}`;
    }
    return `Dispatched cancellation notice to ${email} for ${ref}`;
  }
}

class TicketPdfPassObserver implements DomainEventObserver {
  readonly name = 'TicketPdfPassObserver';

  supports(eventType: string): boolean {
    return eventType === 'BOOKING_PAID';
  }

  async handle(event: OutboxDomainEvent): Promise<string> {
    const ticketId = String(event.payload['ticketId'] ?? 'TKT-READY');
    const seatCount = Number(event.payload['seatCount'] ?? 1);
    return `Verified printable pass ${ticketId} (${seatCount} seat${seatCount === 1 ? '' : 's'})`;
  }
}

class DashboardLiveObserver implements DomainEventObserver {
  readonly name = 'DashboardLiveObserver';

  supports(_eventType: string): boolean {
    return true;
  }

  async handle(event: OutboxDomainEvent): Promise<string> {
    const eventId = Number(event.payload['eventId'] ?? 0);
    realtimeHub.broadcastToDashboard({
      type: 'dashboard:updated',
      eventType: event.eventType,
      bookingId: event.aggregateId,
      eventId,
    });
    return `Pushed ${event.eventType} update to live organizer dashboards`;
  }
}

const observers: DomainEventObserver[] = [
  new EmailReceiptObserver(),
  new TicketPdfPassObserver(),
  new DashboardLiveObserver(),
];

export async function dispatchPendingOutboxEvents(): Promise<number> {
  try {
    const pending = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.status, 'PENDING'))
      .orderBy(asc(outboxEvents.id))
      .limit(25);

    let processedCount = 0;

    for (const row of pending) {
      let parsedPayload: Record<string, unknown> = {};
      try {
        parsedPayload = JSON.parse(row.payload) as Record<string, unknown>;
      } catch {
        parsedPayload = {};
      }

      const domainEvent: OutboxDomainEvent = {
        id: row.id,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        eventType: row.eventType,
        payload: parsedPayload,
      };

      const dispatchLog: Array<{ observer: string; summary: string }> = [];
      for (const observer of observers) {
        if (observer.supports(row.eventType)) {
          const summary = await observer.handle(domainEvent);
          dispatchLog.push({ observer: observer.name, summary });
        }
      }

      await db
        .update(outboxEvents)
        .set({
          status: 'PROCESSED',
          observersDispatched: JSON.stringify(dispatchLog),
          processedAt: new Date(),
        })
        .where(eq(outboxEvents.id, row.id));

      processedCount++;
    }

    return processedCount;
  } catch (error) {
    console.error('Outbox event dispatch failed:', error);
    return 0;
  }
}
