import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  requireAuth,
  optionalAuth,
  requireOrganizer,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  cancelBooking,
  checkoutBooking,
  DomainError,
  getEventSeatMap,
  getOrganizerDashboard,
  getUserBookings,
  holdSeats,
  listConcurrencyRuns,
  listEventsWithStats,
  runConcurrencyRace,
  updateEventPricingStrategy,
} from './src/services/ticketingService.ts';
import { realtimeHub } from './src/domain/realtime.ts';
import { BookingStateMachine, type BookingState } from './src/domain/bookingState.ts';
import type { PricingStrategyCode } from './src/domain/pricing.ts';

function handleRouteError(res: Response, error: unknown, fallbackMessage: string) {
  if (error instanceof DomainError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
    return;
  }
  console.error(fallbackMessage, error);
  const message = error instanceof Error ? error.message : fallbackMessage;
  res.status(500).json({ error: message });
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Attach WebSocket server to port 3000 HTTP server
  realtimeHub.attach(server);

  // Authenticated profile endpoint
  app.get('/api/me', requireAuth, (req: AuthRequest, res: Response) => {
    res.json({ user: req.dbUser });
  });

  // Public Event Catalog with live availability & strategy quotes
  app.get('/api/events', async (_req: Request, res: Response) => {
    try {
      const items = await listEventsWithStats();
      res.json({ events: items });
    } catch (error) {
      handleRouteError(res, error, 'Failed to fetch events');
    }
  });

  // Public + Authenticated Event Seat Map
  app.get('/api/events/:id/seats', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const eventId = Number(req.params['id']);
      if (!Number.isInteger(eventId) || eventId <= 0) {
        res.status(400).json({ error: 'Invalid event ID.' });
        return;
      }
      const data = await getEventSeatMap(eventId, req.dbUser?.id);
      res.json(data);
    } catch (error) {
      handleRouteError(res, error, 'Failed to fetch seat map');
    }
  });

  // Atomic 10-minute seat hold (requires Firebase Auth)
  app.post('/api/holds', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const eventId = Number(req.body?.eventId);
      const seatIds = Array.isArray(req.body?.seatIds)
        ? req.body.seatIds.map((v: unknown) => Number(v))
        : [];

      if (!Number.isInteger(eventId) || eventId <= 0) {
        res.status(400).json({ error: 'Invalid event ID.' });
        return;
      }

      const result = await holdSeats({
        eventId,
        seatIds,
        user: req.dbUser!,
      });
      res.status(201).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to hold seats');
    }
  });

  // Checkout booking (Chain of Responsibility -> Payment Factory/Adapter -> State Machine -> Ticket Builder -> Outbox + Observers)
  app.post(
    '/api/bookings/:id/checkout',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const bookingId = Number(req.params['id']);
        if (!Number.isInteger(bookingId) || bookingId <= 0) {
          res.status(400).json({ error: 'Invalid booking ID.' });
          return;
        }
        const paymentProvider = String(req.body?.paymentProvider ?? 'stripe_test');
        const cardLast4 = String(req.body?.cardLast4 ?? '4242').replace(/\D/g, '').slice(-4);
        const simulateDecline = Boolean(req.body?.simulateDecline);

        const result = await checkoutBooking({
          bookingId,
          user: req.dbUser!,
          paymentProvider,
          cardLast4: cardLast4 || '4242',
          simulateDecline,
        });
        res.json(result);
      } catch (error) {
        handleRouteError(res, error, 'Checkout failed');
      }
    },
  );

  // Cancel active seat hold (releases seats atomically & broadcasts WebSocket event)
  app.post(
    '/api/bookings/:id/cancel',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const bookingId = Number(req.params['id']);
        if (!Number.isInteger(bookingId) || bookingId <= 0) {
          res.status(400).json({ error: 'Invalid booking ID.' });
          return;
        }
        const result = await cancelBooking({
          bookingId,
          user: req.dbUser!,
        });
        res.json(result);
      } catch (error) {
        handleRouteError(res, error, 'Cancellation failed');
      }
    },
  );

  // Demonstrate Booking State Machine guard against illegal transitions
  app.post(
    '/api/bookings/verify-transition',
    requireAuth,
    (req: AuthRequest, res: Response) => {
      const from = String(req.body?.from ?? '');
      const to = String(req.body?.to ?? '') as BookingState;
      try {
        const next = BookingStateMachine.transition(from, to);
        res.json({ allowed: true, from, to: next });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Illegal booking state transition.';
        res.status(409).json({ allowed: false, from, to, error: message });
      }
    },
  );

  // Authenticated user's own bookings and assembled tickets
  app.get('/api/my/bookings', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const list = await getUserBookings(req.dbUser!.id);
      res.json({ bookings: list });
    } catch (error) {
      handleRouteError(res, error, 'Failed to fetch bookings');
    }
  });

  // Public concurrency benchmark history
  app.get('/api/concurrency/runs', async (_req: Request, res: Response) => {
    try {
      const runs = await listConcurrencyRuns();
      res.json({ runs });
    } catch (error) {
      handleRouteError(res, error, 'Failed to fetch concurrency runs');
    }
  });

  // Execute live 500-user concurrency race against a real PostgreSQL seat row
  app.post(
    '/api/concurrency/run',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = Number(req.body?.eventId);
        const seatId = req.body?.seatId ? Number(req.body.seatId) : undefined;
        const contenders = req.body?.contenders ? Number(req.body.contenders) : 500;

        if (!Number.isInteger(eventId) || eventId <= 0) {
          res.status(400).json({ error: 'Valid event ID is required.' });
          return;
        }

        const result = await runConcurrencyRace({
          eventId,
          seatId,
          contenders,
          actorUser: req.dbUser!,
        });
        res.status(201).json(result);
      } catch (error) {
        handleRouteError(res, error, 'Concurrency race failed');
      }
    },
  );

  // Organizer Sales Dashboard overview (requires sign-in)
  app.get('/api/dashboard/overview', requireAuth, async (_req: AuthRequest, res: Response) => {
    try {
      const data = await getOrganizerDashboard();
      res.json(data);
    } catch (error) {
      handleRouteError(res, error, 'Failed to load dashboard');
    }
  });

  // Organizer Strategy Pattern swap (hot-swap pricing rules for an event)
  app.patch(
    '/api/organizer/events/:id/pricing',
    requireAuth,
    requireOrganizer,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = Number(req.params['id']);
        const pricingStrategy = String(req.body?.pricingStrategy ?? '') as PricingStrategyCode;

        if (!Number.isInteger(eventId) || eventId <= 0) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const result = await updateEventPricingStrategy(eventId, pricingStrategy);
        res.json(result);
      } catch (error) {
        handleRouteError(res, error, 'Failed to update pricing strategy');
      }
    },
  );

  // Mount Vite in development or static dist in production
  const isProd = process.env['NODE_ENV'] === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env['PORT'] ?? 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`SeatRush server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
