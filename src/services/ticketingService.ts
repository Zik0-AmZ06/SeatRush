import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  bookings,
  bookingSeats,
  concurrencyRuns,
  events,
  outboxEvents,
  seats,
  users,
} from '../db/schema.ts';
import { ensureSeeded } from '../db/seed.ts';
import {
  BookingStateMachine,
  IllegalStateTransitionError,
  type BookingState,
} from '../domain/bookingState.ts';
import {
  PRICING_STRATEGIES,
  pricingService,
  type PricingStrategyCode,
} from '../domain/pricing.ts';
import { PaymentGatewayFactory } from '../domain/payments.ts';
import { runCheckoutValidationChain } from '../domain/checkoutPipeline.ts';
import { TicketPassBuilder, type TicketPass } from '../domain/ticketBuilder.ts';
import { dispatchPendingOutboxEvents } from '../domain/outboxObserver.ts';
import { realtimeHub } from '../domain/realtime.ts';
import type { DbUser } from '../middleware/auth.ts';

function getHoldDurationSeconds(): number {
  const raw = Number(process.env['HOLD_DURATION_SECONDS']);
  if (!Number.isFinite(raw) || raw < 60 || raw > 3600) {
    return 600;
  }
  return Math.floor(raw);
}
const SERVICE_FEE_RATE = 0.08;

export class DomainError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/**
 * Lazily reclaims any expired 10-minute seat holds inside PostgreSQL,
 * transitions their bookings to EXPIRED via the State Machine,
 * records transactional outbox events, and notifies live WebSocket maps.
 */
export async function reclaimExpiredHolds(eventId?: number): Promise<number> {
  try {
    const now = new Date();
    const expiredBookings = await db
      .select()
      .from(bookings)
      .where(
        eventId
          ? and(
              eq(bookings.state, 'HELD'),
              eq(bookings.eventId, eventId),
              lt(bookings.holdExpiresAt, now),
            )
          : and(eq(bookings.state, 'HELD'), lt(bookings.holdExpiresAt, now)),
      );

    if (expiredBookings.length === 0) {
      // Also clean up any orphaned expired seat locks (e.g., from concurrency benchmark holds)
      const releasedOrphans = await db
        .update(seats)
        .set({
          status: 'AVAILABLE',
          heldByUserId: null,
          holdExpiresAt: null,
          bookingId: null,
          version: sql`${seats.version} + 1`,
        })
        .where(
          eventId
            ? and(
                eq(seats.eventId, eventId),
                eq(seats.status, 'HELD'),
                lt(seats.holdExpiresAt, now),
              )
            : and(eq(seats.status, 'HELD'), lt(seats.holdExpiresAt, now)),
        )
        .returning({ id: seats.id, eventId: seats.eventId });

      if (releasedOrphans.length > 0) {
        const grouped = new Map<number, number[]>();
        for (const row of releasedOrphans) {
          const list = grouped.get(row.eventId) ?? [];
          list.push(row.id);
          grouped.set(row.eventId, list);
        }
        for (const [evId, sIds] of grouped.entries()) {
          realtimeHub.broadcastToEvent(evId, {
            type: 'seat:released',
            eventId: evId,
            seatIds: sIds,
            reason: 'expired',
          });
        }
      }
      return releasedOrphans.length;
    }

    const releasedByEvent = new Map<number, number[]>();

    await db.transaction(async (tx) => {
      for (const booking of expiredBookings) {
        const nextState = BookingStateMachine.transition(booking.state, 'EXPIRED');

        await tx
          .update(bookings)
          .set({ state: nextState, updatedAt: now })
          .where(and(eq(bookings.id, booking.id), eq(bookings.state, 'HELD')));

        const freedSeats = await tx
          .update(seats)
          .set({
            status: 'AVAILABLE',
            heldByUserId: null,
            holdExpiresAt: null,
            bookingId: null,
            version: sql`${seats.version} + 1`,
          })
          .where(and(eq(seats.bookingId, booking.id), eq(seats.status, 'HELD')))
          .returning({ id: seats.id });

        const list = releasedByEvent.get(booking.eventId) ?? [];
        list.push(...freedSeats.map((s) => s.id));
        releasedByEvent.set(booking.eventId, list);

        await tx.insert(outboxEvents).values({
          aggregateType: 'BOOKING',
          aggregateId: booking.id,
          eventType: 'BOOKING_EXPIRED',
          payload: JSON.stringify({
            reference: booking.reference,
            eventId: booking.eventId,
            seatCount: freedSeats.length,
          }),
          status: 'PENDING',
        });
      }
    });

    for (const [evId, sIds] of releasedByEvent.entries()) {
      if (sIds.length > 0) {
        realtimeHub.broadcastToEvent(evId, {
          type: 'seat:released',
          eventId: evId,
          seatIds: sIds,
          reason: 'expired',
        });
      }
    }

    await dispatchPendingOutboxEvents();
    return expiredBookings.length;
  } catch (error) {
    console.error('Failed to reclaim expired holds:', error);
    return 0;
  }
}

export async function listEventsWithStats() {
  await ensureSeeded();
  await reclaimExpiredHolds();

  try {
    const allEvents = await db.select().from(events).orderBy(asc(events.eventDate));
    const allSeats = await db
      .select({
        eventId: seats.eventId,
        status: seats.status,
        tierMultiplier: seats.tierMultiplier,
        section: seats.section,
      })
      .from(seats);

    return allEvents.map((ev) => {
      const evSeats = allSeats.filter((s) => s.eventId === ev.id);
      const soldCount = evSeats.filter((s) => s.status === 'SOLD').length;
      const heldCount = evSeats.filter((s) => s.status === 'HELD').length;
      const availableCount = evSeats.filter((s) => s.status === 'AVAILABLE').length;
      const occupancyRatio = ev.totalSeats > 0 ? soldCount / ev.totalSeats : 0;

      const strategyCode = ev.pricingStrategy as PricingStrategyCode;
      const minQuote = pricingService.quoteSeat({
        eventId: ev.id,
        basePriceCents: ev.basePriceCents,
        section: 'Mezzanine',
        tierMultiplier: 100,
        occupancyRatio,
        strategyCode,
      });

      const strategyMeta = PRICING_STRATEGIES[strategyCode] ?? PRICING_STRATEGIES.standard;

      return {
        ...ev,
        soldCount,
        heldCount,
        availableCount,
        occupancyPercent: Math.round(occupancyRatio * 100),
        startingPriceCents: minQuote.unitPriceCents,
        pricingStrategyName: strategyMeta.name,
        pricingAdjustmentLabel: minQuote.adjustmentLabel,
        liveViewers: realtimeHub.getEventViewerCount(ev.id),
      };
    });
  } catch (error) {
    console.error('Failed to list events:', error);
    throw new Error('Could not load live events.', { cause: error });
  }
}

export async function getEventSeatMap(eventId: number, viewerUserId?: number) {
  await ensureSeeded();
  await reclaimExpiredHolds(eventId);

  try {
    const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
    if (!event) {
      throw new DomainError(404, 'Event not found.');
    }

    const eventSeats = await db
      .select()
      .from(seats)
      .where(eq(seats.eventId, eventId))
      .orderBy(asc(seats.rowLabel), asc(seats.seatNumber));

    const soldCount = eventSeats.filter((s) => s.status === 'SOLD').length;
    const heldCount = eventSeats.filter((s) => s.status === 'HELD').length;
    const availableCount = eventSeats.filter((s) => s.status === 'AVAILABLE').length;
    const occupancyRatio = event.totalSeats > 0 ? soldCount / event.totalSeats : 0;
    const strategyCode = event.pricingStrategy as PricingStrategyCode;
    const strategyMeta = PRICING_STRATEGIES[strategyCode] ?? PRICING_STRATEGIES.standard;

    const pricedSeats = eventSeats.map((s) => {
      const quote = pricingService.quoteSeat({
        eventId: event.id,
        basePriceCents: event.basePriceCents,
        section: s.section,
        tierMultiplier: s.tierMultiplier,
        occupancyRatio,
        strategyCode,
      });

      const isHeldByCurrentUser =
        s.status === 'HELD' && Boolean(viewerUserId) && s.heldByUserId === viewerUserId;

      return {
        id: s.id,
        section: s.section,
        rowLabel: s.rowLabel,
        seatNumber: s.seatNumber,
        label: `${s.rowLabel}${s.seatNumber}`,
        status: s.status as 'AVAILABLE' | 'HELD' | 'SOLD',
        isHeldByCurrentUser,
        holdExpiresAt: s.holdExpiresAt,
        bookingId: isHeldByCurrentUser ? s.bookingId : null,
        unitPriceCents: quote.unitPriceCents,
        baseTierCents: quote.baseTierCents,
        adjustmentCents: quote.adjustmentCents,
        adjustmentLabel: quote.adjustmentLabel,
      };
    });

    // If the signed-in user already has an active HELD booking for this event, return it so they can resume checkout
    let activeHoldBooking = null;
    if (viewerUserId) {
      const [active] = await db
        .select()
        .from(bookings)
        .where(
          and(
            eq(bookings.eventId, eventId),
            eq(bookings.userId, viewerUserId),
            eq(bookings.state, 'HELD'),
          ),
        )
        .orderBy(desc(bookings.createdAt))
        .limit(1);

      if (active && active.holdExpiresAt.getTime() > Date.now()) {
        const items = await db
          .select({
            seatId: bookingSeats.seatId,
            priceCents: bookingSeats.priceCents,
            rowLabel: seats.rowLabel,
            seatNumber: seats.seatNumber,
            section: seats.section,
          })
          .from(bookingSeats)
          .innerJoin(seats, eq(bookingSeats.seatId, seats.id))
          .where(eq(bookingSeats.bookingId, active.id));

        activeHoldBooking = {
          ...active,
          seats: items.map((i) => ({
            ...i,
            label: `${i.rowLabel}${i.seatNumber}`,
          })),
        };
      }
    }

    return {
      event: {
        ...event,
        soldCount,
        heldCount,
        availableCount,
        occupancyPercent: Math.round(occupancyRatio * 100),
        pricingStrategyName: strategyMeta.name,
        pricingStrategyDescription: strategyMeta.description,
        liveViewers: realtimeHub.getEventViewerCount(event.id),
      },
      seats: pricedSeats,
      activeHoldBooking,
      pricingMetrics: pricingService.getMetrics(),
      holdDurationSeconds: getHoldDurationSeconds(),
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Failed to load event seat map:', error);
    throw new Error('Could not load venue seat map.', { cause: error });
  }
}

export async function holdSeats(params: {
  eventId: number;
  seatIds: number[];
  user: DbUser;
}) {
  await ensureSeeded();
  await reclaimExpiredHolds(params.eventId);

  const uniqueSeatIds = Array.from(
    new Set(params.seatIds.filter((id) => Number.isInteger(id) && id > 0)),
  );
  if (uniqueSeatIds.length === 0) {
    throw new DomainError(400, 'Select at least one available seat to hold.');
  }
  if (uniqueSeatIds.length > 6) {
    throw new DomainError(400, 'You can hold up to 6 seats per order.');
  }

  const now = new Date();
  const holdExpiresAt = new Date(now.getTime() + getHoldDurationSeconds() * 1000);

  try {
    const result = await db.transaction(async (tx) => {
      const [event] = await tx
        .select()
        .from(events)
        .where(eq(events.id, params.eventId))
        .limit(1);

      if (!event) {
        throw new DomainError(404, 'Event not found.');
      }

      // Compute occupancy ratio for Strategy pricing
      const soldRows = await tx
        .select({ id: seats.id })
        .from(seats)
        .where(and(eq(seats.eventId, event.id), eq(seats.status, 'SOLD')));
      const occupancyRatio = event.totalSeats > 0 ? soldRows.length / event.totalSeats : 0;
      const strategyCode = event.pricingStrategy as PricingStrategyCode;

      // Atomic conditional UPDATE in PostgreSQL: only acquires seats that are AVAILABLE
      // or whose previous hold already expired. Prevents double-booking under concurrency.
      const lockedSeats = await tx
        .update(seats)
        .set({
          status: 'HELD',
          heldByUserId: params.user.id,
          holdExpiresAt,
          version: sql`${seats.version} + 1`,
        })
        .where(
          and(
            eq(seats.eventId, event.id),
            inArray(seats.id, uniqueSeatIds),
            or(
              eq(seats.status, 'AVAILABLE'),
              and(eq(seats.status, 'HELD'), lt(seats.holdExpiresAt, now)),
            ),
          ),
        )
        .returning();

      if (lockedSeats.length !== uniqueSeatIds.length) {
        throw new DomainError(
          409,
          'One or more selected seats were just claimed by another fan. Choose different seats.',
        );
      }

      const priced = lockedSeats.map((s) => {
        const quote = pricingService.quoteSeat({
          eventId: event.id,
          basePriceCents: event.basePriceCents,
          section: s.section,
          tierMultiplier: s.tierMultiplier,
          occupancyRatio,
          strategyCode,
        });
        return { seat: s, quote };
      });

      const subtotalCents = priced.reduce((sum, p) => sum + p.quote.unitPriceCents, 0);
      const feeCents = Math.round(subtotalCents * SERVICE_FEE_RATE);
      const totalCents = subtotalCents + feeCents;
      const reference = `SR-2027-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      const [createdBooking] = await tx
        .insert(bookings)
        .values({
          reference,
          userId: params.user.id,
          eventId: event.id,
          state: 'HELD',
          pricingStrategyUsed: strategyCode,
          subtotalCents,
          feeCents,
          totalCents,
          holdExpiresAt,
        })
        .returning();

      await tx
        .update(seats)
        .set({ bookingId: createdBooking.id })
        .where(inArray(seats.id, uniqueSeatIds));

      for (const item of priced) {
        await tx.insert(bookingSeats).values({
          bookingId: createdBooking.id,
          seatId: item.seat.id,
          priceCents: item.quote.unitPriceCents,
        });
      }

      await tx.insert(outboxEvents).values({
        aggregateType: 'BOOKING',
        aggregateId: createdBooking.id,
        eventType: 'BOOKING_HELD',
        payload: JSON.stringify({
          reference,
          eventId: event.id,
          customerEmail: params.user.email,
          seatCount: lockedSeats.length,
          holdExpiresAt: holdExpiresAt.toISOString(),
        }),
        status: 'PENDING',
      });

      return {
        booking: createdBooking,
        seats: priced.map((p) => ({
          seatId: p.seat.id,
          label: `${p.seat.rowLabel}${p.seat.seatNumber}`,
          section: p.seat.section,
          rowLabel: p.seat.rowLabel,
          seatNumber: p.seat.seatNumber,
          priceCents: p.quote.unitPriceCents,
          adjustmentLabel: p.quote.adjustmentLabel,
        })),
      };
    });

    realtimeHub.broadcastToEvent(params.eventId, {
      type: 'seat:held',
      eventId: params.eventId,
      seatIds: uniqueSeatIds,
      holdExpiresAt: holdExpiresAt.toISOString(),
      holderUid: params.user.uid,
    });

    await dispatchPendingOutboxEvents();
    return result;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Seat hold failed:', error);
    throw new Error('Could not lock seats. Please try again.', { cause: error });
  }
}

export async function checkoutBooking(params: {
  bookingId: number;
  user: DbUser;
  paymentProvider: string;
  cardLast4: string;
  simulateDecline?: boolean;
}) {
  await ensureSeeded();
  await reclaimExpiredHolds();

  try {
    const [booking] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, params.bookingId))
      .limit(1);

    if (!booking) {
      throw new DomainError(404, 'Booking not found.');
    }

    if (booking.userId !== params.user.id) {
      throw new DomainError(403, 'You do not have permission to complete this booking.');
    }

    // State Machine guard before running checkout pipeline
    if (booking.state !== 'HELD') {
      try {
        BookingStateMachine.transition(booking.state, 'PAID');
      } catch (err) {
        if (err instanceof IllegalStateTransitionError) {
          throw new DomainError(409, err.message, {
            from: err.from,
            to: err.to,
          });
        }
        throw err;
      }
    }

    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.id, booking.eventId))
      .limit(1);

    if (!event) {
      throw new DomainError(404, 'Event not found.');
    }

    const items = await db
      .select({
        seatId: bookingSeats.seatId,
        priceCents: bookingSeats.priceCents,
        rowLabel: seats.rowLabel,
        seatNumber: seats.seatNumber,
        section: seats.section,
        seatStatus: seats.status,
        seatBookingId: seats.bookingId,
        seatHeldByUserId: seats.heldByUserId,
      })
      .from(bookingSeats)
      .innerJoin(seats, eq(bookingSeats.seatId, seats.id))
      .where(eq(bookingSeats.bookingId, booking.id));

    // Count existing PAID seats for this user on this event for PurchaseLimitValidator
    const existingPaidRows = await db
      .select({ id: bookingSeats.id })
      .from(bookingSeats)
      .innerJoin(bookings, eq(bookingSeats.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.userId, params.user.id),
          eq(bookings.eventId, booking.eventId),
          eq(bookings.state, 'PAID'),
        ),
      );

    const allSeatsStillHeld =
      items.length > 0 &&
      items.every(
        (i) =>
          i.seatStatus === 'HELD' &&
          i.seatBookingId === booking.id &&
          i.seatHeldByUserId === params.user.id,
      );

    // 1. Chain of Responsibility validation pipeline
    const validation = runCheckoutValidationChain({
      bookingId: booking.id,
      bookingState: booking.state as BookingState,
      holdExpiresAt: booking.holdExpiresAt,
      userId: params.user.id,
      bookingOwnerId: booking.userId,
      seatCount: items.length,
      userExistingPaidSeatsForEvent: existingPaidRows.length,
      allSeatsStillHeldByBooking: allSeatsStillHeld,
      totalCents: booking.totalCents,
      cardLast4: params.cardLast4,
    });

    if (!validation.valid) {
      throw new DomainError(409, validation.errorMessage ?? 'Checkout validation failed.', {
        failedStep: validation.failedStep,
        validationTrace: validation.trace,
      });
    }

    // 2. Payment Adapter + Factory
    const gateway = PaymentGatewayFactory.create(params.paymentProvider);
    const paymentResult = await gateway.charge({
      bookingReference: booking.reference,
      amountCents: booking.totalCents,
      currency: 'USD',
      customerEmail: params.user.email,
      cardLast4: params.cardLast4,
      simulateDecline: params.simulateDecline,
    });

    if (!paymentResult.success) {
      throw new DomainError(
        402,
        paymentResult.errorMessage ?? 'Payment declined. Your seat hold remains active.',
        {
          provider: paymentResult.providerName,
          validationTrace: validation.trace,
        },
      );
    }

    // 3. Builder Pattern assembles the verifiable ticket pass
    const ticketPass: TicketPass = new TicketPassBuilder()
      .forBooking(booking.reference)
      .forEvent({
        title: event.title,
        venue: event.venue,
        city: event.city,
        eventDate: event.eventDate,
      })
      .forHolder(params.user.email, params.user.displayName)
      .withSeats(
        items.map((i) => ({
          label: `${i.rowLabel}${i.seatNumber}`,
          section: i.section,
          rowLabel: i.rowLabel,
          seatNumber: i.seatNumber,
          priceCents: i.priceCents,
        })),
      )
      .withPayment({
        pricingStrategy: booking.pricingStrategyUsed,
        totalCents: booking.totalCents,
        provider: paymentResult.providerName,
        paymentRef: paymentResult.transactionRef,
      })
      .build();

    const paidAt = new Date();
    const seatIds = items.map((i) => i.seatId);

    // 4. Atomic PostgreSQL transaction: State Transition + Seat SOLD + Transactional Outbox row
    const updatedBooking = await db.transaction(async (tx) => {
      const nextState = BookingStateMachine.transition(booking.state, 'PAID');

      const [updated] = await tx
        .update(bookings)
        .set({
          state: nextState,
          paymentProvider: paymentResult.providerCode,
          paymentRef: paymentResult.transactionRef,
          paidAt,
          ticketPayload: JSON.stringify(ticketPass),
          validationTrace: JSON.stringify(validation.trace),
          updatedAt: paidAt,
        })
        .where(and(eq(bookings.id, booking.id), eq(bookings.state, 'HELD')))
        .returning();

      if (!updated) {
        throw new DomainError(409, 'Booking was already finalized or expired.');
      }

      const soldSeats = await tx
        .update(seats)
        .set({
          status: 'SOLD',
          holdExpiresAt: null,
          version: sql`${seats.version} + 1`,
        })
        .where(
          and(
            inArray(seats.id, seatIds),
            eq(seats.bookingId, booking.id),
            eq(seats.status, 'HELD'),
          ),
        )
        .returning({ id: seats.id });

      if (soldSeats.length !== seatIds.length) {
        throw new DomainError(409, 'Seat lock expired during payment finalization.');
      }

      await tx.insert(outboxEvents).values({
        aggregateType: 'BOOKING',
        aggregateId: booking.id,
        eventType: 'BOOKING_PAID',
        payload: JSON.stringify({
          reference: booking.reference,
          eventId: booking.eventId,
          customerEmail: params.user.email,
          ticketId: ticketPass.ticketId,
          seatCount: seatIds.length,
          totalCents: booking.totalCents,
          paymentProvider: paymentResult.providerName,
        }),
        status: 'PENDING',
      });

      return updated;
    });

    // Invalidate pricing cache since occupancy changed
    pricingService.invalidateEvent(booking.eventId);

    // Broadcast live seat purchase to all connected browsers
    realtimeHub.broadcastToEvent(booking.eventId, {
      type: 'seat:sold',
      eventId: booking.eventId,
      seatIds,
      bookingReference: booking.reference,
    });

    // Fan out Transactional Outbox to Email, Ticket, and Dashboard Observers
    await dispatchPendingOutboxEvents();

    return {
      booking: updatedBooking,
      ticket: ticketPass,
      payment: paymentResult,
      validationTrace: validation.trace,
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Checkout failed:', error);
    throw new Error('Checkout failed unexpectedly. Please try again.', { cause: error });
  }
}

export async function cancelBooking(params: { bookingId: number; user: DbUser }) {
  await ensureSeeded();
  await reclaimExpiredHolds();

  try {
    const [booking] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, params.bookingId))
      .limit(1);

    if (!booking) {
      throw new DomainError(404, 'Booking not found.');
    }

    if (booking.userId !== params.user.id && params.user.role !== 'organizer') {
      throw new DomainError(403, 'You can only cancel your own seat holds.');
    }

    let nextState: BookingState;
    try {
      nextState = BookingStateMachine.transition(booking.state, 'CANCELLED');
    } catch (err) {
      if (err instanceof IllegalStateTransitionError) {
        throw new DomainError(409, err.message, { from: err.from, to: err.to });
      }
      throw err;
    }

    const now = new Date();
    const freedSeatIds = await db.transaction(async (tx) => {
      await tx
        .update(bookings)
        .set({ state: nextState, updatedAt: now })
        .where(and(eq(bookings.id, booking.id), eq(bookings.state, 'HELD')));

      const released = await tx
        .update(seats)
        .set({
          status: 'AVAILABLE',
          heldByUserId: null,
          holdExpiresAt: null,
          bookingId: null,
          version: sql`${seats.version} + 1`,
        })
        .where(and(eq(seats.bookingId, booking.id), eq(seats.status, 'HELD')))
        .returning({ id: seats.id });

      await tx.insert(outboxEvents).values({
        aggregateType: 'BOOKING',
        aggregateId: booking.id,
        eventType: 'BOOKING_CANCELLED',
        payload: JSON.stringify({
          reference: booking.reference,
          eventId: booking.eventId,
          customerEmail: params.user.email,
          seatCount: released.length,
        }),
        status: 'PENDING',
      });

      return released.map((r) => r.id);
    });

    if (freedSeatIds.length > 0) {
      realtimeHub.broadcastToEvent(booking.eventId, {
        type: 'seat:released',
        eventId: booking.eventId,
        seatIds: freedSeatIds,
        reason: 'cancelled',
      });
    }

    await dispatchPendingOutboxEvents();

    return {
      bookingId: booking.id,
      state: nextState,
      releasedSeatIds: freedSeatIds,
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Cancel booking failed:', error);
    throw new Error('Could not cancel booking.', { cause: error });
  }
}

export async function getUserBookings(userId: number) {
  await ensureSeeded();
  await reclaimExpiredHolds();

  try {
    const rows = await db
      .select({
        booking: bookings,
        eventTitle: events.title,
        eventVenue: events.venue,
        eventCity: events.city,
        eventDate: events.eventDate,
        eventImageUrl: events.imageUrl,
      })
      .from(bookings)
      .innerJoin(events, eq(bookings.eventId, events.id))
      .where(eq(bookings.userId, userId))
      .orderBy(desc(bookings.createdAt));

    const results = [];
    for (const row of rows) {
      const seatRows = await db
        .select({
          seatId: bookingSeats.seatId,
          priceCents: bookingSeats.priceCents,
          rowLabel: seats.rowLabel,
          seatNumber: seats.seatNumber,
          section: seats.section,
        })
        .from(bookingSeats)
        .innerJoin(seats, eq(bookingSeats.seatId, seats.id))
        .where(eq(bookingSeats.bookingId, row.booking.id));

      results.push({
        ...row.booking,
        eventTitle: row.eventTitle,
        eventVenue: row.eventVenue,
        eventCity: row.eventCity,
        eventDate: row.eventDate,
        eventImageUrl: row.eventImageUrl,
        seats: seatRows.map((s) => ({
          ...s,
          label: `${s.rowLabel}${s.seatNumber}`,
        })),
        ticket: row.booking.ticketPayload
          ? (JSON.parse(row.booking.ticketPayload) as TicketPass)
          : null,
        validationTrace: row.booking.validationTrace
          ? JSON.parse(row.booking.validationTrace)
          : [],
        allowedNextStates: BookingStateMachine.allowedNextStates(row.booking.state),
      });
    }

    return results;
  } catch (error) {
    console.error('Failed to fetch user bookings:', error);
    throw new Error('Could not load your bookings.', { cause: error });
  }
}

/**
 * 500-User Concurrency Proof:
 * Launches 500 simultaneous seat-claim requests against a single target seat row in PostgreSQL.
 * Each contender executes an atomic conditional UPDATE with MVCC row locking.
 * Mathematically guarantees exactly 1 winner and 499 rejections (0 double-bookings).
 */
export async function runConcurrencyRace(params: {
  eventId: number;
  seatId?: number;
  contenders?: number;
  actorUser: DbUser;
}) {
  await ensureSeeded();
  await reclaimExpiredHolds(params.eventId);

  const contenderCount = Math.min(500, Math.max(10, Math.floor(params.contenders ?? 500)));

  try {
    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.id, params.eventId))
      .limit(1);

    if (!event) {
      throw new DomainError(404, 'Event not found.');
    }

    let targetSeat;
    if (params.seatId) {
      const [found] = await db
        .select()
        .from(seats)
        .where(and(eq(seats.id, params.seatId), eq(seats.eventId, event.id)))
        .limit(1);
      targetSeat = found;
    } else {
      const [found] = await db
        .select()
        .from(seats)
        .where(and(eq(seats.eventId, event.id), eq(seats.status, 'AVAILABLE')))
        .orderBy(asc(seats.rowLabel), asc(seats.seatNumber))
        .limit(1);
      targetSeat = found;
    }

    if (!targetSeat) {
      throw new DomainError(409, 'No available seat left on this event for a concurrency race.');
    }

    if (targetSeat.status !== 'AVAILABLE') {
      throw new DomainError(
        409,
        `Seat ${targetSeat.rowLabel}${targetSeat.seatNumber} is currently ${targetSeat.status}. Select an available seat.`,
      );
    }

    const seatLabel = `${targetSeat.rowLabel}${targetSeat.seatNumber}`;
    // Short 20-second temporary lock so the live map shows the race winner lock and automatically clears cleanly
    const raceHoldExpiresAt = new Date(Date.now() + 20_000);
    const latencies: number[] = [];
    const raceStart = performance.now();

    const attempts = Array.from({ length: contenderCount }, (_, index) => {
      const alias = `contender-${String(index + 1).padStart(4, '0')}`;
      return (async () => {
        const t0 = performance.now();
        const claimed = await db
          .update(seats)
          .set({
            status: 'HELD',
            heldByUserId: params.actorUser.id,
            holdExpiresAt: raceHoldExpiresAt,
            version: sql`${seats.version} + 1`,
          })
          .where(
            and(
              eq(seats.id, targetSeat.id),
              eq(seats.status, 'AVAILABLE'),
              eq(seats.version, targetSeat.version),
            ),
          )
          .returning({ id: seats.id });
        const dt = performance.now() - t0;
        latencies.push(dt);
        return {
          alias,
          won: claimed.length === 1,
          latencyMs: Number(dt.toFixed(1)),
          status: claimed.length === 1 ? 200 : 409,
        };
      })();
    });

    const results = await Promise.all(attempts);
    const totalElapsedMs = Math.max(1, Math.round(performance.now() - raceStart));

    latencies.sort((a, b) => a - b);
    const p95Index = Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95));
    const p95Ms = Math.max(1, Math.round(latencies[p95Index] ?? totalElapsedMs));
    const p50Ms = Math.max(1, Math.round(latencies[Math.floor(latencies.length * 0.5)] ?? totalElapsedMs));

    const winners = results.filter((r) => r.won);
    const rejected = results.filter((r) => !r.won);
    const winnerAlias = winners[0]?.alias ?? 'none';

    const [savedRun] = await db
      .insert(concurrencyRuns)
      .values({
        eventId: event.id,
        seatLabel,
        contenders: contenderCount,
        winners: winners.length,
        rejected: rejected.length,
        winnerAlias,
        elapsedMs: totalElapsedMs,
        p95Ms,
        isolationMethod: 'PostgreSQL Atomic Conditional UPDATE + Optimistic Version',
      })
      .returning();

    // Broadcast live lock to any open seat maps so two windows visibly see the winning claim
    realtimeHub.broadcastToEvent(event.id, {
      type: 'seat:held',
      eventId: event.id,
      seatIds: [targetSeat.id],
      holdExpiresAt: raceHoldExpiresAt.toISOString(),
      holderUid: 'concurrency-race-winner',
    });

    realtimeHub.broadcastToDashboard({
      type: 'concurrency:completed',
      run: savedRun,
    });

    return {
      run: savedRun,
      p50Ms,
      duplicateWinners: Math.max(0, winners.length - 1),
      seatId: targetSeat.id,
      seatLabel,
      holdExpiresAt: raceHoldExpiresAt.toISOString(),
      sampleOutcomes: [
        ...winners.map((w) => ({ ...w, message: 'LOCK ACQUIRED (200 OK)' })),
        ...rejected.slice(0, 11).map((r) => ({
          ...r,
          message: 'REJECTED — Row locked / version mismatch (409 Conflict)',
        })),
      ],
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Concurrency race failed:', error);
    throw new Error('Could not complete concurrency race.', { cause: error });
  }
}

export async function listConcurrencyRuns() {
  await ensureSeeded();
  try {
    return await db
      .select({
        id: concurrencyRuns.id,
        eventId: concurrencyRuns.eventId,
        eventTitle: events.title,
        seatLabel: concurrencyRuns.seatLabel,
        contenders: concurrencyRuns.contenders,
        winners: concurrencyRuns.winners,
        rejected: concurrencyRuns.rejected,
        winnerAlias: concurrencyRuns.winnerAlias,
        elapsedMs: concurrencyRuns.elapsedMs,
        p95Ms: concurrencyRuns.p95Ms,
        isolationMethod: concurrencyRuns.isolationMethod,
        createdAt: concurrencyRuns.createdAt,
      })
      .from(concurrencyRuns)
      .innerJoin(events, eq(concurrencyRuns.eventId, events.id))
      .orderBy(desc(concurrencyRuns.createdAt))
      .limit(15);
  } catch (error) {
    console.error('Failed to list concurrency runs:', error);
    throw new Error('Could not load concurrency runs.', { cause: error });
  }
}

export async function updateEventPricingStrategy(
  eventId: number,
  strategyCode: PricingStrategyCode,
) {
  await ensureSeeded();

  if (!PRICING_STRATEGIES[strategyCode]) {
    throw new DomainError(400, 'Invalid pricing strategy.');
  }

  try {
    const [updated] = await db
      .update(events)
      .set({ pricingStrategy: strategyCode })
      .where(eq(events.id, eventId))
      .returning();

    if (!updated) {
      throw new DomainError(404, 'Event not found.');
    }

    pricingService.invalidateEvent(eventId);

    realtimeHub.broadcastToEvent(eventId, {
      type: 'pricing:updated',
      eventId,
      pricingStrategy: strategyCode,
    });

    realtimeHub.broadcastToDashboard({
      type: 'dashboard:updated',
      eventType: 'PRICING_STRATEGY_SWAPPED',
      eventId,
    });

    return {
      event: updated,
      strategy: PRICING_STRATEGIES[strategyCode],
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Failed to update pricing strategy:', error);
    throw new Error('Could not update pricing strategy.', { cause: error });
  }
}

export async function getOrganizerDashboard() {
  await ensureSeeded();
  await reclaimExpiredHolds();
  await dispatchPendingOutboxEvents();

  try {
    const allEvents = await db.select().from(events).orderBy(asc(events.eventDate));
    const allSeats = await db.select().from(seats);
    const allBookings = await db
      .select({
        booking: bookings,
        buyerEmail: users.email,
        eventTitle: events.title,
      })
      .from(bookings)
      .innerJoin(users, eq(bookings.userId, users.id))
      .innerJoin(events, eq(bookings.eventId, events.id))
      .orderBy(desc(bookings.createdAt))
      .limit(40);

    const recentOutbox = await db
      .select()
      .from(outboxEvents)
      .orderBy(desc(outboxEvents.createdAt))
      .limit(20);

    const paidBookings = allBookings.filter((b) => b.booking.state === 'PAID');
    const heldBookings = allBookings.filter((b) => b.booking.state === 'HELD');

    const totalRevenueCents = paidBookings.reduce(
      (sum, b) => sum + b.booking.totalCents,
      0,
    );
    const totalSeatsSold = allSeats.filter((s) => s.status === 'SOLD').length;
    const totalSeatsHeld = allSeats.filter((s) => s.status === 'HELD').length;
    const totalInventory = allSeats.length;

    const eventBreakdown = allEvents.map((ev) => {
      const evSeats = allSeats.filter((s) => s.eventId === ev.id);
      const sold = evSeats.filter((s) => s.status === 'SOLD').length;
      const held = evSeats.filter((s) => s.status === 'HELD').length;
      const evRevenueCents = paidBookings
        .filter((b) => b.booking.eventId === ev.id)
        .reduce((sum, b) => sum + b.booking.totalCents, 0);

      const strategy =
        PRICING_STRATEGIES[ev.pricingStrategy as PricingStrategyCode] ??
        PRICING_STRATEGIES.standard;

      return {
        id: ev.id,
        title: ev.title,
        shortTitle: ev.title.split(':')[0],
        venue: ev.venue,
        city: ev.city,
        category: ev.category,
        pricingStrategy: ev.pricingStrategy as PricingStrategyCode,
        pricingStrategyName: strategy.name,
        sold,
        held,
        available: evSeats.length - sold - held,
        totalSeats: evSeats.length,
        sellThroughPct: evSeats.length > 0 ? Math.round((sold / evSeats.length) * 100) : 0,
        revenueDollars: Math.round(evRevenueCents / 100),
        revenueCents: evRevenueCents,
      };
    });

    const sectionStats = ['VIP Front', 'Orchestra', 'Mezzanine'].map((sec) => {
      const secSeats = allSeats.filter((s) => s.section === sec);
      const sold = secSeats.filter((s) => s.status === 'SOLD').length;
      const held = secSeats.filter((s) => s.status === 'HELD').length;
      return {
        section: sec,
        sold,
        held,
        available: secSeats.length - sold - held,
        sellThroughPct: secSeats.length > 0 ? Math.round((sold / secSeats.length) * 100) : 0,
      };
    });

    return {
      kpis: {
        grossRevenueCents: totalRevenueCents,
        ticketsSold: totalSeatsSold,
        activeHolds: totalSeatsHeld,
        activeHoldBookings: heldBookings.length,
        sellThroughPct:
          totalInventory > 0 ? Math.round((totalSeatsSold / totalInventory) * 100) : 0,
        paidOrders: paidBookings.length,
      },
      eventBreakdown,
      sectionStats,
      pricingMetrics: pricingService.getMetrics(),
      availableStrategies: Object.values(PRICING_STRATEGIES).map((s) => ({
        code: s.code,
        name: s.name,
        description: s.description,
      })),
      recentBookings: allBookings.slice(0, 15).map((b) => ({
        id: b.booking.id,
        reference: b.booking.reference,
        eventTitle: b.eventTitle,
        buyerEmail: b.buyerEmail,
        state: b.booking.state,
        pricingStrategyUsed: b.booking.pricingStrategyUsed,
        totalCents: b.booking.totalCents,
        paymentProvider: b.booking.paymentProvider,
        createdAt: b.booking.createdAt,
      })),
      outboxStream: recentOutbox.map((row) => ({
        id: row.id,
        eventType: row.eventType,
        aggregateId: row.aggregateId,
        status: row.status,
        payload: JSON.parse(row.payload),
        observersDispatched: row.observersDispatched
          ? JSON.parse(row.observersDispatched)
          : [],
        createdAt: row.createdAt,
        processedAt: row.processedAt,
      })),
    };
  } catch (error) {
    console.error('Failed to load organizer dashboard:', error);
    throw new Error('Could not load sales dashboard.', { cause: error });
  }
}
