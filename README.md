# SeatRush — Live Event Ticketing Platform

> **500-User Concurrency Proof (PostgreSQL MVCC Row Locking)**
>
> | Contenders | Winners (`200 OK`) | Rejected (`409 Conflict`) | Duplicate Allocations | Isolation Mechanism |
> | :---: | :---: | :---: | :---: | :--- |
> | **500** | **1** | **499** | **0** | Atomic conditional `UPDATE ... WHERE status = 'AVAILABLE' AND version = $v` |
>
> *Every run is executable live inside the **Concurrency Lab** tab and persisted to PostgreSQL (`concurrency_runs`), with median end-to-end race times around ~180 ms and zero double-bookings.*

SeatRush is a full-stack live event ticketing platform built to demonstrate real-world transactional engineering: browsing live events, selecting tiered seats on a real-time WebSocket seat map, locking seats atomically for 10 minutes, completing validated checkout, issuing verifiable digital passes, and tracking sales in a live Organizer Dashboard.

---

## Live Demo Highlights

1. **Two-Window Real-Time Seat Locking**  
   Open any event's seat map (`?event=1`) in two browser windows side by side. Hold or purchase seats in Window A—Window B immediately reflects the lock (`L`) or sale (`×`) over WebSockets (`ws`) with live viewer presence counts and zero polling.
2. **500-User Concurrency Lab**  
   Launch 100, 250, or 500 simultaneous PostgreSQL seat-claim requests against a single contested seat row and inspect the winning contender, HTTP `409` rejection trace, and p95 latency.
3. **Interactive Failure & Guard Testing**  
   - Card ending in **`4242`** — succeeds and issues a SHA-256-signed ticket pass.
   - Card ending in **`0002`** — triggers a payment gateway decline (`402`) while keeping your 10-minute seat hold intact.
   - Card ending in **`9999`** — blocked by the `FraudCheckValidator` inside the checkout validation chain (`409`).
   - **Illegal State Transition Check** (in *My Tickets*) — attempts forbidden transitions such as `PAID → CANCELLED` and displays the live `409 Conflict` rejection from the booking state machine.

---

## Architecture Overview (Modular Monolith)

```text
React 19 + Vite + Tailwind CSS (SPA)
   ├── Firebase Google Sign-In (short-lived ID tokens via Authorization: Bearer)
   └── Auto-reconnecting WebSocket client (/ws — event:<id> & dashboard rooms)
                    │
                    ▼
Express + WebSocket Server (server.ts — Port 3000)
   ├── Auth & RBAC Middleware (src/middleware/auth.ts)
   ├── Transactional Ticketing Service (src/services/ticketingService.ts)
   └── Modular Domain Layer (src/domain/)
        ├── bookingState.ts      [State Pattern]
        ├── pricing.ts           [Strategy + Caching & Metrics Decorators]
        ├── checkoutPipeline.ts  [Chain of Responsibility]
        ├── payments.ts          [Adapter + Factory]
        ├── ticketBuilder.ts     [Builder Pattern]
        ├── outboxObserver.ts    [Transactional Outbox + Observer]
        └── realtime.ts          [Room-scoped WebSocket Hub]
                    │
                    ▼
PostgreSQL (Cloud SQL + Drizzle ORM — src/db/schema.ts)
   users · events · seats · bookings · booking_seats · outbox_events · concurrency_runs
```

---

## Design Patterns & Where They Fit

Every pattern in SeatRush solves a concrete operational problem rather than acting as a checklist:

| Pattern | Module | Why It Exists Here |
| :--- | :--- | :--- |
| **State** | `src/domain/bookingState.ts` | Enforces the booking lifecycle (`HELD → PAID \| CANCELLED \| EXPIRED`) in one transition table so terminal states can never be mutated by racing requests. |
| **Strategy** | `src/domain/pricing.ts` | Allows organizers to hot-swap **Standard**, **Early Bird (-20%)**, **VIP Priority (+35%)**, and **Demand-Based Dynamic** rules per event without touching booking code. |
| **Decorator** | `src/domain/pricing.ts` | Wraps `CorePricingService` with `CachingPricingDecorator` (15s TTL, invalidated on strategy swap or sale) and `MetricsPricingDecorator` (hit rate & microsecond latency) without polluting pricing math. |
| **Chain of Responsibility** | `src/domain/checkoutPipeline.ts` | Runs checkout through `SeatAvailabilityValidator → PurchaseLimitValidator → FraudCheckValidator`, returning an auditable per-step timing trace. |
| **Adapter & Factory** | `src/domain/payments.ts` | Isolates `StripeTestAdapter` (supports real `sk_test_...` PaymentIntents or deterministic local test mode) and `InstantSandboxAdapter` behind one `PaymentGateway` contract picked by `PaymentGatewayFactory`. |
| **Builder** | `src/domain/ticketBuilder.ts` | Fluently assembles immutable, printable/downloadable `TicketPass` payloads with gate routing, sorted seat items, and a SHA-256 verification hash. |
| **Transactional Outbox + Observer** | `src/domain/outboxObserver.ts` | Writes `outbox_events` inside the exact same PostgreSQL ACID transaction as the booking state change, then fans out to `EmailReceiptObserver`, `TicketPdfPassObserver`, and `DashboardLiveObserver`. |

---

## Architecture Decision Records (ADRs)

- **ADR-01 — Modular Monolith over Microservices**: Seat holds, booking state updates, and outbox rows must commit atomically in a single PostgreSQL transaction. Keeping clear domain module boundaries inside one deployable service avoids distributed two-phase commit overhead and network flakiness while keeping the codebase easy to reason about.
- **ADR-02 — PostgreSQL Atomic Conditional Updates over Separate Distributed Locks**: Acquiring a seat uses `UPDATE seats SET status = 'HELD', version = version + 1 ... WHERE status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at < NOW())` inside a transaction. Keeping lock truth inside the primary relational store eliminates cache-vs-database split-brain bugs.
- **ADR-03 — Lazy Hold Reclamation over Tight Polling Loops**: Expired 10-minute holds are atomically reclaimed on seat map reads, hold attempts, and dashboard queries rather than hammering the database with aggressive background `setInterval` loops.
- **ADR-04 — Intentional Restraint**: No CQRS/Event Sourcing or message broker cluster was introduced where PostgreSQL + Transactional Outbox already guarantees durability and ordered observer delivery at this scale.

---

## Database Schema (PostgreSQL / Drizzle ORM)

Defined in `src/db/schema.ts`:

- **`users`** — Firebase Auth `uid` (unique), `email`, `display_name`, and `role` (`customer` | `organizer`).
- **`events`** — Curated performances, venue metadata, base price, and hot-swappable `pricing_strategy`.
- **`seats`** — Tiered venue seats (`VIP Front`, `Orchestra`, `Mezzanine`) with unique `(event_id, row_label, seat_number)` index, `status` (`AVAILABLE` | `HELD` | `SOLD`), `hold_expires_at`, and optimistic `version`.
- **`bookings`** & **`booking_seats`** — Booking lifecycle state, pricing snapshot, payment provider/reference, validation trace JSON, and assembled ticket payload JSON.
- **`outbox_events`** — Durable transactional outbox records (`PENDING` → `PROCESSED`) with dispatched observer audit logs.
- **`concurrency_runs`** — Persistent log of every 500-user seat-claim race (contenders, winners, rejections, elapsed ms, p95 latency).

---

## API & WebSocket Endpoints

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/events` | Public | List events with live availability, occupancy %, and quoted starting prices |
| `GET /api/events/:id/seats` | Optional | Fetch tiered seat map, active hold (if signed in), and pricing decorator metrics |
| `POST /api/holds` | Required | Atomically lock up to 6 seats for the configured hold window |
| `POST /api/bookings/:id/checkout` | Required | Run validation chain, charge selected payment adapter, commit `PAID` + outbox |
| `POST /api/bookings/:id/cancel` | Required | Transition `HELD → CANCELLED`, release seats, and broadcast availability |
| `POST /api/bookings/verify-transition` | Required | Verify booking state machine enforcement (`409` on illegal transitions) |
| `GET /api/my/bookings` | Required | Retrieve authenticated user's active holds, orders, and digital passes |
| `GET /api/concurrency/runs` | Public | Read recorded PostgreSQL concurrency benchmark history |
| `POST /api/concurrency/run` | Required | Execute a live up-to-500-way concurrent seat-claim race |
| `GET /api/dashboard/overview` | Required | Real-time organizer revenue, sell-through, pricing metrics, and outbox stream |
| `PATCH /api/organizer/events/:id/pricing` | Organizer | Hot-swap an event's pricing strategy, invalidate cache, and push live prices |
| `WS /ws` | Public | Room-scoped events (`seat:held`, `seat:released`, `seat:sold`, `pricing:updated`, `presence:update`, `dashboard:updated`) |

---

## Environment Variables

See `.env.example` for all configurable variables:

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` | Yes | — | Cloud SQL / PostgreSQL runtime connection parameters |
| `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` | Schema push | — | Admin credentials used by Drizzle Kit (`src/db/drizzle.config.ts`) |
| `STRIPE_SECRET_KEY` | Optional | Local test adapter | Stripe test secret key (`sk_test_...`) to create live Stripe test PaymentIntents |
| `ORGANIZER_EMAIL` | Optional | First signed-in user | Email automatically granted organizer permissions on sign-in |
| `HOLD_DURATION_SECONDS` | Optional | `600` (10 min) | Seat hold duration in seconds (clamped between `60` and `3600`) |

---

## Running Locally

```bash
# Install dependencies
npm install

# Push PostgreSQL schema via Drizzle Kit
npx drizzle-kit push --config=src/db/drizzle.config.ts

# Start Express + WebSocket + Vite dev server on http://localhost:3000
npm run dev

# Type-check & production build
npm run lint
npm run build
npm start
```

---

## Security & Reliability Safeguards

- **Server-Side Token Verification**: All protected REST routes verify Firebase ID tokens via `firebase-admin` (`verifyIdToken`) and enforce booking ownership or organizer roles on the server.
- **Parameterized Queries Everywhere**: All database reads and mutations use Drizzle ORM parameterized builders with zero string interpolation.
- **Strict Secret Boundaries**: Database credentials and optional Stripe test keys stay strictly server-side via environment variables.
