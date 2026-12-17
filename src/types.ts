export type PricingStrategyCode = 'standard' | 'early_bird' | 'vip_surge' | 'demand';

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
  role: string;
}

export interface EventSummary {
  id: number;
  slug: string;
  title: string;
  subtitle: string;
  category: string;
  venue: string;
  city: string;
  eventDate: string;
  imageUrl: string;
  basePriceCents: number;
  pricingStrategy: PricingStrategyCode;
  pricingStrategyName: string;
  pricingAdjustmentLabel?: string;
  pricingStrategyDescription?: string;
  totalSeats: number;
  soldCount: number;
  heldCount: number;
  availableCount: number;
  occupancyPercent: number;
  startingPriceCents?: number;
  liveViewers: number;
}

export interface SeatItem {
  id: number;
  section: string;
  rowLabel: string;
  seatNumber: number;
  label: string;
  status: 'AVAILABLE' | 'HELD' | 'SOLD';
  isHeldByCurrentUser: boolean;
  holdExpiresAt: string | null;
  bookingId: number | null;
  unitPriceCents: number;
  baseTierCents: number;
  adjustmentCents: number;
  adjustmentLabel: string;
}

export interface ValidationStep {
  step: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface TicketSeat {
  label: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  priceCents: number;
}

export interface TicketPass {
  ticketId: string;
  bookingReference: string;
  eventTitle: string;
  venue: string;
  city: string;
  eventDateIso: string;
  doorsOpenNote: string;
  gate: string;
  holderEmail: string;
  holderName: string;
  seats: TicketSeat[];
  pricingStrategy: string;
  totalCents: number;
  paymentProvider: string;
  paymentRef: string;
  verificationHash: string;
  issuedAtIso: string;
}

export interface ActiveHoldBooking {
  id: number;
  reference: string;
  eventId: number;
  state: 'HELD' | 'PAID' | 'CANCELLED' | 'EXPIRED';
  pricingStrategyUsed: string;
  subtotalCents: number;
  feeCents: number;
  totalCents: number;
  holdExpiresAt: string;
  seats: Array<{
    seatId: number;
    label: string;
    section: string;
    rowLabel: string;
    seatNumber: number;
    priceCents: number;
  }>;
}

export interface UserBookingRecord extends ActiveHoldBooking {
  eventTitle: string;
  eventVenue: string;
  eventCity: string;
  eventDate: string;
  eventImageUrl: string;
  paymentProvider: string | null;
  paymentRef: string | null;
  paidAt: string | null;
  ticket: TicketPass | null;
  validationTrace: ValidationStep[];
  allowedNextStates: string[];
  createdAt: string;
}

export interface PricingMetrics {
  totalQuotes: number;
  cacheHits: number;
  cacheMisses: number;
  cacheHitRate: number;
  avgDurationUs: number;
}

export interface ConcurrencyRunRecord {
  id: number;
  eventId: number;
  eventTitle?: string;
  seatLabel: string;
  contenders: number;
  winners: number;
  rejected: number;
  winnerAlias: string;
  elapsedMs: number;
  p95Ms: number;
  isolationMethod: string;
  createdAt: string;
}

export interface ConcurrencyLiveResult {
  run: ConcurrencyRunRecord;
  p50Ms: number;
  duplicateWinners: number;
  seatId: number;
  seatLabel: string;
  holdExpiresAt: string;
  sampleOutcomes: Array<{
    alias: string;
    won: boolean;
    latencyMs: number;
    status: number;
    message: string;
  }>;
}

export interface OrganizerDashboardData {
  kpis: {
    grossRevenueCents: number;
    ticketsSold: number;
    activeHolds: number;
    activeHoldBookings: number;
    sellThroughPct: number;
    paidOrders: number;
  };
  eventBreakdown: Array<{
    id: number;
    title: string;
    shortTitle: string;
    venue: string;
    city: string;
    category: string;
    pricingStrategy: PricingStrategyCode;
    pricingStrategyName: string;
    sold: number;
    held: number;
    available: number;
    totalSeats: number;
    sellThroughPct: number;
    revenueDollars: number;
    revenueCents: number;
  }>;
  sectionStats: Array<{
    section: string;
    sold: number;
    held: number;
    available: number;
    sellThroughPct: number;
  }>;
  pricingMetrics: PricingMetrics;
  availableStrategies: Array<{
    code: PricingStrategyCode;
    name: string;
    description: string;
  }>;
  recentBookings: Array<{
    id: number;
    reference: string;
    eventTitle: string;
    buyerEmail: string;
    state: string;
    pricingStrategyUsed: string;
    totalCents: number;
    paymentProvider: string | null;
    createdAt: string;
  }>;
  outboxStream: Array<{
    id: number;
    eventType: string;
    aggregateId: number;
    status: string;
    payload: Record<string, unknown>;
    observersDispatched: Array<{ observer: string; summary: string }>;
    createdAt: string;
    processedAt: string | null;
  }>;
}
