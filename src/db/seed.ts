import { count, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  bookings,
  bookingSeats,
  concurrencyRuns,
  events,
  outboxEvents,
  seats,
  users,
} from './schema.ts';
import { TicketPassBuilder } from '../domain/ticketBuilder.ts';

let seedPromise: Promise<void> | null = null;

interface EventSeed {
  slug: string;
  title: string;
  subtitle: string;
  category: string;
  venue: string;
  city: string;
  eventDate: Date;
  imageUrl: string;
  basePriceCents: number;
  pricingStrategy: 'standard' | 'early_bird' | 'vip_surge' | 'demand';
  preSoldIndices: number[];
}

const SEED_EVENTS: EventSeed[] = [
  {
    slug: 'nordic-philharmonic-nocturne',
    title: 'Nordic Philharmonic: Winter Nocturne',
    subtitle: 'Mahler Symphony No. 5 in the main timber hall with guest conductor Astrid Lindholm.',
    category: 'Symphony',
    venue: 'Konserthus Main Hall',
    city: 'Copenhagen',
    eventDate: new Date('2027-02-14T19:30:00Z'),
    imageUrl: '/src/assets/images/hero_symphony_hall_1797505209948.jpg',
    basePriceCents: 9500,
    pricingStrategy: 'demand',
    preSoldIndices: [0, 1, 2, 3, 4, 11, 12, 13, 14, 22, 23, 24, 25, 26, 27, 33, 34, 35, 36, 42, 43, 44, 45, 51, 52, 53, 62, 63],
  },
  {
    slug: 'kalt-modular-live-berlin',
    title: 'KALT: Analog Modular A/V Live',
    subtitle: 'Four-hour spatial quadraphonic synthesizer set inside Kraftwerk industrial concrete vault.',
    category: 'Electronic',
    venue: 'Kraftwerk Halle B',
    city: 'Berlin',
    eventDate: new Date('2027-02-27T21:00:00Z'),
    imageUrl: '/src/assets/images/event_electronic_arena_1797505213005.jpg',
    basePriceCents: 6800,
    pricingStrategy: 'vip_surge',
    preSoldIndices: [1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 23, 24, 25, 26, 31, 32, 33, 34, 41, 42, 43, 44, 45, 54, 55, 56, 60, 61, 62, 63, 64],
  },
  {
    slug: 'montreux-quartet-velvet-sessions',
    title: 'Henrik Nyman Quartet: Velvet Sessions',
    subtitle: 'Unamplified grand piano, upright bass, and tenor saxophone recorded direct to tape.',
    category: 'Jazz',
    venue: 'Théâtre des Acacias',
    city: 'Geneva',
    eventDate: new Date('2027-03-08T20:00:00Z'),
    imageUrl: '/src/assets/images/event_jazz_theatre_1797505213852.jpg',
    basePriceCents: 8200,
    pricingStrategy: 'early_bird',
    preSoldIndices: [2, 3, 4, 5, 13, 14, 15, 24, 25, 35, 36, 44, 45, 52, 53],
  },
  {
    slug: 'distributed-systems-summit-zurich',
    title: 'Systems Craft Summit 2027',
    subtitle: 'Single-track architecture conference on databases, consensus protocols, and reliable platforms.',
    category: 'Summit',
    venue: 'Kunsthaus Auditorium',
    city: 'Zurich',
    eventDate: new Date('2027-03-22T09:00:00Z'),
    imageUrl: '/src/assets/images/event_tech_summit_1797505212279.jpg',
    basePriceCents: 14000,
    pricingStrategy: 'standard',
    preSoldIndices: [0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 21, 22, 23, 24, 25, 26, 32, 33, 34, 35, 42, 43, 44, 53, 54, 55, 63, 64],
  },
];

const ROW_LAYOUT = [
  { row: 'A', section: 'VIP Front', multiplier: 160, seats: 10 },
  { row: 'B', section: 'VIP Front', multiplier: 160, seats: 10 },
  { row: 'C', section: 'Orchestra', multiplier: 120, seats: 10 },
  { row: 'D', section: 'Orchestra', multiplier: 120, seats: 10 },
  { row: 'E', section: 'Orchestra', multiplier: 120, seats: 10 },
  { row: 'F', section: 'Mezzanine', multiplier: 100, seats: 10 },
  { row: 'G', section: 'Mezzanine', multiplier: 100, seats: 10 },
  { row: 'H', section: 'Mezzanine', multiplier: 100, seats: 10 },
];

async function runSeed(): Promise<void> {
  const [{ total }] = await db.select({ total: count() }).from(events);
  if (Number(total) > 0) {
    return;
  }

  const [seedBuyer] = await db
    .insert(users)
    .values({
      uid: 'seatrush-boxoffice-seed',
      email: 'boxoffice@seatrush.example',
      displayName: 'Box Office Allocation',
      role: 'customer',
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { displayName: 'Box Office Allocation' },
    })
    .returning();

  for (let eIdx = 0; eIdx < SEED_EVENTS.length; eIdx++) {
    const spec = SEED_EVENTS[eIdx];
    const [createdEvent] = await db
      .insert(events)
      .values({
        slug: spec.slug,
        title: spec.title,
        subtitle: spec.subtitle,
        category: spec.category,
        venue: spec.venue,
        city: spec.city,
        eventDate: spec.eventDate,
        imageUrl: spec.imageUrl,
        basePriceCents: spec.basePriceCents,
        pricingStrategy: spec.pricingStrategy,
        totalSeats: 80,
      })
      .returning();

    const seatValues: Array<{
      eventId: number;
      section: string;
      rowLabel: string;
      seatNumber: number;
      tierMultiplier: number;
      status: string;
    }> = [];

    for (const rowSpec of ROW_LAYOUT) {
      for (let num = 1; num <= rowSpec.seats; num++) {
        seatValues.push({
          eventId: createdEvent.id,
          section: rowSpec.section,
          rowLabel: rowSpec.row,
          seatNumber: num,
          tierMultiplier: rowSpec.multiplier,
          status: 'AVAILABLE',
        });
      }
    }

    const insertedSeats = await db.insert(seats).values(seatValues).returning();

    // Group pre-sold seats into realistic completed bookings so the Organizer Dashboard reflects real PostgreSQL orders
    const chunkSize = 4;
    for (let i = 0; i < spec.preSoldIndices.length; i += chunkSize) {
      const slice = spec.preSoldIndices
        .slice(i, i + chunkSize)
        .map((idx) => insertedSeats[idx])
        .filter(Boolean);
      if (slice.length === 0) continue;

      const seatPrices = slice.map((s) =>
        Math.round((spec.basePriceCents * s.tierMultiplier) / 100),
      );
      const subtotalCents = seatPrices.reduce((a, b) => a + b, 0);
      const feeCents = Math.round(subtotalCents * 0.08);
      const totalCents = subtotalCents + feeCents;
      const ref = `SR-2027-${createdEvent.id}${String(i + 10).padStart(2, '0')}X`;
      const paidDate = new Date(Date.now() - (12 - eIdx * 2 - Math.floor(i / 4)) * 3600_000);

      const ticket = new TicketPassBuilder()
        .forBooking(ref)
        .forEvent({
          title: createdEvent.title,
          venue: createdEvent.venue,
          city: createdEvent.city,
          eventDate: createdEvent.eventDate,
        })
        .forHolder(seedBuyer.email, 'Patron Allocation')
        .withSeats(
          slice.map((s, idx) => ({
            label: `${s.rowLabel}${s.seatNumber}`,
            section: s.section,
            rowLabel: s.rowLabel,
            seatNumber: s.seatNumber,
            priceCents: seatPrices[idx],
          })),
        )
        .withPayment({
          pricingStrategy: spec.pricingStrategy,
          totalCents,
          provider: i % 8 === 0 ? 'sandbox_instant' : 'stripe_test',
          paymentRef: i % 8 === 0 ? `sbx_seed_${createdEvent.id}_${i}` : `pi_test_seed_${createdEvent.id}_${i}`,
        })
        .build();

      const [createdBooking] = await db
        .insert(bookings)
        .values({
          reference: ref,
          userId: seedBuyer.id,
          eventId: createdEvent.id,
          state: 'PAID',
          pricingStrategyUsed: spec.pricingStrategy,
          subtotalCents,
          feeCents,
          totalCents,
          paymentProvider: i % 8 === 0 ? 'sandbox_instant' : 'stripe_test',
          paymentRef: ticket.paymentRef,
          holdExpiresAt: paidDate,
          paidAt: paidDate,
          ticketPayload: JSON.stringify(ticket),
          validationTrace: JSON.stringify([
            { step: 'Seat Availability & Lock Ownership', passed: true, detail: `Verified active lock on ${slice.length} seat(s).`, durationMs: 0.4 },
            { step: 'Per-Event Purchase Limit', passed: true, detail: `${slice.length}/10 event seat allowance used.`, durationMs: 0.1 },
            { step: 'Fraud & Velocity Screening', passed: true, detail: 'Risk score nominal; velocity & card fingerprint passed.', durationMs: 0.2 },
          ]),
          createdAt: paidDate,
          updatedAt: paidDate,
        })
        .returning();

      for (let idx = 0; idx < slice.length; idx++) {
        const s = slice[idx];
        await db.insert(bookingSeats).values({
          bookingId: createdBooking.id,
          seatId: s.id,
          priceCents: seatPrices[idx],
        });
        await db
          .update(seats)
          .set({
            status: 'SOLD',
            bookingId: createdBooking.id,
            version: 1,
          })
          .where(eq(seats.id, s.id));
      }

      if (i === 0) {
        await db.insert(outboxEvents).values({
          aggregateType: 'BOOKING',
          aggregateId: createdBooking.id,
          eventType: 'BOOKING_PAID',
          payload: JSON.stringify({
            reference: ref,
            eventId: createdEvent.id,
            customerEmail: seedBuyer.email,
            ticketId: ticket.ticketId,
            seatCount: slice.length,
            totalCents,
          }),
          status: 'PROCESSED',
          observersDispatched: JSON.stringify([
            { observer: 'EmailReceiptObserver', summary: `Dispatched receipt email to ${seedBuyer.email} for ${ref}` },
            { observer: 'TicketPdfPassObserver', summary: `Verified printable pass ${ticket.ticketId} (${slice.length} seats)` },
            { observer: 'DashboardLiveObserver', summary: 'Pushed BOOKING_PAID update to live organizer dashboards' },
          ]),
          createdAt: paidDate,
          processedAt: paidDate,
        });
      }
    }

    if (eIdx === 0) {
      await db.insert(concurrencyRuns).values({
        eventId: createdEvent.id,
        seatLabel: 'A1',
        contenders: 500,
        winners: 1,
        rejected: 499,
        winnerAlias: 'contender-0142',
        elapsedMs: 184,
        p95Ms: 162,
        isolationMethod: 'PostgreSQL Atomic Conditional UPDATE (MVCC Row Lock)',
      });
    }
  }
}

export async function ensureSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((error) => {
      seedPromise = null;
      console.error('Database seed failed:', error);
      throw new Error('Failed to initialize event catalog.', { cause: error });
    });
  }
  await seedPromise;
}
