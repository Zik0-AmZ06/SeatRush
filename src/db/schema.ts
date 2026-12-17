import { relations } from 'drizzle-orm';
import {
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  role: text('role').notNull().default('customer'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const events = pgTable('events', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  title: text('title').notNull(),
  subtitle: text('subtitle').notNull(),
  category: text('category').notNull(),
  venue: text('venue').notNull(),
  city: text('city').notNull(),
  eventDate: timestamp('event_date').notNull(),
  imageUrl: text('image_url').notNull(),
  basePriceCents: integer('base_price_cents').notNull(),
  pricingStrategy: text('pricing_strategy').notNull().default('demand'),
  totalSeats: integer('total_seats').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const seats = pgTable(
  'seats',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    section: text('section').notNull(),
    rowLabel: text('row_label').notNull(),
    seatNumber: integer('seat_number').notNull(),
    tierMultiplier: integer('tier_multiplier').notNull().default(100),
    status: text('status').notNull().default('AVAILABLE'),
    heldByUserId: integer('held_by_user_id').references(() => users.id),
    holdExpiresAt: timestamp('hold_expires_at'),
    bookingId: integer('booking_id'),
    version: integer('version').notNull().default(0),
  },
  (table) => [
    uniqueIndex('seats_event_row_number_idx').on(
      table.eventId,
      table.rowLabel,
      table.seatNumber,
    ),
  ],
);

export const bookings = pgTable('bookings', {
  id: serial('id').primaryKey(),
  reference: text('reference').notNull().unique(),
  userId: integer('user_id')
    .references(() => users.id)
    .notNull(),
  eventId: integer('event_id')
    .references(() => events.id)
    .notNull(),
  state: text('state').notNull().default('HELD'),
  pricingStrategyUsed: text('pricing_strategy_used').notNull(),
  subtotalCents: integer('subtotal_cents').notNull(),
  feeCents: integer('fee_cents').notNull(),
  totalCents: integer('total_cents').notNull(),
  paymentProvider: text('payment_provider'),
  paymentRef: text('payment_ref'),
  holdExpiresAt: timestamp('hold_expires_at').notNull(),
  paidAt: timestamp('paid_at'),
  ticketPayload: text('ticket_payload'),
  validationTrace: text('validation_trace'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const bookingSeats = pgTable('booking_seats', {
  id: serial('id').primaryKey(),
  bookingId: integer('booking_id')
    .references(() => bookings.id, { onDelete: 'cascade' })
    .notNull(),
  seatId: integer('seat_id')
    .references(() => seats.id, { onDelete: 'cascade' })
    .notNull(),
  priceCents: integer('price_cents').notNull(),
});

export const outboxEvents = pgTable('outbox_events', {
  id: serial('id').primaryKey(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateId: integer('aggregate_id').notNull(),
  eventType: text('event_type').notNull(),
  payload: text('payload').notNull(),
  status: text('status').notNull().default('PENDING'),
  observersDispatched: text('observers_dispatched'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  processedAt: timestamp('processed_at'),
});

export const concurrencyRuns = pgTable('concurrency_runs', {
  id: serial('id').primaryKey(),
  eventId: integer('event_id')
    .references(() => events.id, { onDelete: 'cascade' })
    .notNull(),
  seatLabel: text('seat_label').notNull(),
  contenders: integer('contenders').notNull(),
  winners: integer('winners').notNull(),
  rejected: integer('rejected').notNull(),
  winnerAlias: text('winner_alias').notNull(),
  elapsedMs: integer('elapsed_ms').notNull(),
  p95Ms: integer('p95_ms').notNull(),
  isolationMethod: text('isolation_method').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  bookings: many(bookings),
}));

export const eventsRelations = relations(events, ({ many }) => ({
  seats: many(seats),
  bookings: many(bookings),
  concurrencyRuns: many(concurrencyRuns),
}));

export const bookingsRelations = relations(bookings, ({ one, many }) => ({
  user: one(users, { fields: [bookings.userId], references: [users.id] }),
  event: one(events, { fields: [bookings.eventId], references: [events.id] }),
  items: many(bookingSeats),
}));

export const bookingSeatsRelations = relations(bookingSeats, ({ one }) => ({
  booking: one(bookings, { fields: [bookingSeats.bookingId], references: [bookings.id] }),
  seat: one(seats, { fields: [bookingSeats.seatId], references: [seats.id] }),
}));
