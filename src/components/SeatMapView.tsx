import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clock,
  CreditCard,
  Lock,
  ShieldCheck,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import type {
  ActiveHoldBooking,
  AppUser,
  EventSummary,
  PricingMetrics,
  SeatItem,
  TicketPass,
  ValidationStep,
} from '../types.ts';
import { authFetch, optionalAuthFetch } from '../lib/firebase.ts';
import {
  formatCountdown,
  formatCurrency,
  formatEventDate,
  formatEventTime,
} from '../lib/format.ts';
import { useSeatRushSocket, type RealtimeMessage } from '../hooks/useSeatRushSocket.ts';

interface SeatMapViewProps {
  eventId: number;
  user: AppUser | null;
  onBack: () => void;
  onRequireSignIn: () => void;
  onOpenTicket: (ticket: TicketPass) => void;
  onBookingCompleted: () => void;
}

const SECTIONS = [
  { name: 'VIP Front', rows: ['A', 'B'], subtitle: 'Rows A–B · Priority acoustic foyer' },
  { name: 'Orchestra', rows: ['C', 'D', 'E'], subtitle: 'Rows C–E · Main floor center' },
  { name: 'Mezzanine', rows: ['F', 'G', 'H'], subtitle: 'Rows F–H · Elevated sightline' },
];

export function SeatMapView({
  eventId,
  user,
  onBack,
  onRequireSignIn,
  onOpenTicket,
  onBookingCompleted,
}: SeatMapViewProps) {
  const [event, setEvent] = useState<EventSummary | null>(null);
  const [seats, setSeats] = useState<SeatItem[]>([]);
  const [activeHold, setActiveHold] = useState<ActiveHoldBooking | null>(null);
  const [pricingMetrics, setPricingMetrics] = useState<PricingMetrics | null>(null);
  const [holdDurationSeconds, setHoldDurationSeconds] = useState<number>(600);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [hoveredSeat, setHoveredSeat] = useState<SeatItem | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);

  // Checkout state
  const [paymentProvider, setPaymentProvider] = useState<'stripe_test' | 'sandbox_instant'>(
    'stripe_test',
  );
  const [cardLast4, setCardLast4] = useState('4242');
  const [completedReceipt, setCompletedReceipt] = useState<{
    reference: string;
    ticket: TicketPass;
    validationTrace: ValidationStep[];
    paymentProviderName: string;
    paymentRef: string;
  } | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const fetchSeatMap = useCallback(async () => {
    try {
      const res = await optionalAuthFetch(`/api/events/${eventId}/seats`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load seat map.');
      }
      setEvent(data.event);
      setSeats(data.seats);
      setActiveHold(data.activeHoldBooking ?? null);
      setPricingMetrics(data.pricingMetrics ?? null);
      if (typeof data.holdDurationSeconds === 'number') {
        setHoldDurationSeconds(data.holdDurationSeconds);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load seat map.');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    setLoading(true);
    setSelectedIds([]);
    setCompletedReceipt(null);
    setActionError(null);
    fetchSeatMap();
  }, [fetchSeatMap, user?.uid]);

  // Countdown tick for active 10-minute seat hold
  useEffect(() => {
    if (!activeHold) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (new Date(activeHold.holdExpiresAt).getTime() <= current) {
        setActiveHold(null);
        setLiveNotice('Your 10-minute hold expired and the seats were released.');
        fetchSeatMap();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeHold, fetchSeatMap]);

  // Real-time WebSocket room updates for instant multi-window seat locking
  const handleSocketMessage = useCallback(
    (msg: RealtimeMessage) => {
      if (msg.type === 'presence:update' && msg.eventId === eventId) {
        setEvent((prev) =>
          prev ? { ...prev, liveViewers: msg.viewers ?? prev.liveViewers } : prev,
        );
        return;
      }

      if (msg.eventId !== eventId) return;

      if (msg.type === 'seat:held' && Array.isArray(msg.seatIds)) {
        const claimedIds = new Set(msg.seatIds);
        const isMine = Boolean(user?.uid) && msg.holderUid === user?.uid;

        setSeats((prev) =>
          prev.map((seat) =>
            claimedIds.has(seat.id)
              ? {
                  ...seat,
                  status: 'HELD',
                  isHeldByCurrentUser: isMine,
                  holdExpiresAt: msg.holdExpiresAt ?? null,
                }
              : seat,
          ),
        );

        if (!isMine) {
          setSelectedIds((prev) => {
            const removed = prev.filter((id) => claimedIds.has(id));
            if (removed.length > 0) {
              setLiveNotice(
                'Another buyer just locked a seat in your selection. Your list was updated.',
              );
            }
            return prev.filter((id) => !claimedIds.has(id));
          });
        }
      } else if (msg.type === 'seat:released' && Array.isArray(msg.seatIds)) {
        const freedIds = new Set(msg.seatIds);
        setSeats((prev) =>
          prev.map((seat) =>
            freedIds.has(seat.id)
              ? {
                  ...seat,
                  status: 'AVAILABLE',
                  isHeldByCurrentUser: false,
                  holdExpiresAt: null,
                  bookingId: null,
                }
              : seat,
          ),
        );
      } else if (msg.type === 'seat:sold' && Array.isArray(msg.seatIds)) {
        const soldIds = new Set(msg.seatIds);
        setSeats((prev) =>
          prev.map((seat) =>
            soldIds.has(seat.id)
              ? {
                  ...seat,
                  status: 'SOLD',
                  isHeldByCurrentUser: false,
                  holdExpiresAt: null,
                }
              : seat,
          ),
        );
        setSelectedIds((prev) => prev.filter((id) => !soldIds.has(id)));
      } else if (msg.type === 'pricing:updated') {
        setLiveNotice('Pricing rule updated live by the organizer. Seat prices refreshed.');
        fetchSeatMap();
      }
    },
    [eventId, user?.uid, fetchSeatMap],
  );

  const { connected } = useSeatRushSocket({
    eventId,
    onMessage: handleSocketMessage,
  });

  const seatMapByRow = useMemo(() => {
    const map = new Map<string, SeatItem[]>();
    for (const seat of seats) {
      const list = map.get(seat.rowLabel) ?? [];
      list.push(seat);
      map.set(seat.rowLabel, list);
    }
    return map;
  }, [seats]);

  const selectedSeats = useMemo(
    () => seats.filter((s) => selectedIds.includes(s.id)),
    [seats, selectedIds],
  );

  const selectedSubtotal = selectedSeats.reduce((sum, s) => sum + s.unitPriceCents, 0);
  const selectedFee = Math.round(selectedSubtotal * 0.08);
  const selectedTotal = selectedSubtotal + selectedFee;

  const toggleSeatSelection = (seat: SeatItem) => {
    if (seat.status !== 'AVAILABLE' || activeHold) return;
    setActionError(null);
    setLiveNotice(null);
    setCompletedReceipt(null);
    setSelectedIds((prev) => {
      if (prev.includes(seat.id)) {
        return prev.filter((id) => id !== seat.id);
      }
      if (prev.length >= 6) {
        setActionError('You can select up to 6 seats per order.');
        return prev;
      }
      return [...prev, seat.id];
    });
  };

  const handleHoldSeats = async () => {
    if (!user) {
      onRequireSignIn();
      return;
    }
    if (selectedIds.length === 0) return;

    setActionBusy(true);
    setActionError(null);
    setLiveNotice(null);
    try {
      const res = await authFetch('/api/holds', {
        method: 'POST',
        body: JSON.stringify({ eventId, seatIds: selectedIds }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not acquire seat hold.');
      }

      setActiveHold({
        ...data.booking,
        seats: data.seats,
      });
      setSelectedIds([]);
      setNowMs(Date.now());
      await fetchSeatMap();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to hold seats.');
      await fetchSeatMap();
    } finally {
      setActionBusy(false);
    }
  };

  const handleReleaseHold = async () => {
    if (!activeHold) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await authFetch(`/api/bookings/${activeHold.id}/cancel`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not release hold.');
      }
      setActiveHold(null);
      setLiveNotice('Hold cancelled and seats released back to live inventory.');
      await fetchSeatMap();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to release hold.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCheckout = async () => {
    if (!activeHold) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await authFetch(`/api/bookings/${activeHold.id}/checkout`, {
        method: 'POST',
        body: JSON.stringify({
          paymentProvider,
          cardLast4: cardLast4.replace(/\D/g, '').slice(-4) || '4242',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Checkout failed.');
      }
      setActiveHold(null);
      setCompletedReceipt({
        reference: data.booking.reference,
        ticket: data.ticket,
        validationTrace: data.validationTrace ?? [],
        paymentProviderName: data.payment?.providerName ?? paymentProvider,
        paymentRef: data.payment?.transactionRef ?? data.booking.paymentRef,
      });
      await fetchSeatMap();
      onBookingCompleted();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Checkout failed.');
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-[1280px] mx-auto px-6 py-12 space-y-6">
        <div className="h-10 w-64 bg-[#EBEBE6] rounded animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-8 h-[560px] bg-[#EBEBE6] rounded-lg animate-pulse" />
          <div className="lg:col-span-4 h-[560px] bg-[#EBEBE6] rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !event) {
    return (
      <div className="max-w-[1280px] mx-auto px-6 py-12">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm text-[#45474B] hover:text-[#111214] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to events</span>
        </button>
        <div className="mt-6 bg-white border border-[#E4E4E0] rounded-lg p-8 max-w-lg">
          <h2 className="font-display text-lg font-semibold text-[#111214]">
            Seat map unavailable
          </h2>
          <p className="mt-2 text-sm text-[#5C5E63]">{error || 'Event not found.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1280px] mx-auto px-6 py-8 space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#E4E4E0] pb-5">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C5E63] hover:text-[#111214] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>All Events</span>
          </button>
          <h1 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#111214]">
            {event.title}
          </h1>
          <p className="mt-1 text-xs text-[#5C5E63] flex flex-wrap items-center gap-2">
            <span>
              {event.venue}, {event.city}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {formatEventDate(event.eventDate)} at {formatEventTime(event.eventDate)}
            </span>
            <span aria-hidden="true">·</span>
            <span>Pricing: {event.pricingStrategyName}</span>
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs text-[#45474B] shrink-0">
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span
              className={`w-2 h-2 rounded-full ${
                connected ? 'bg-[#16A34A]' : 'bg-[#D97706]'
              }`}
              aria-hidden="true"
            />
            <span>{connected ? 'WebSocket synced' : 'Reconnecting'}</span>
          </div>
          <span aria-hidden="true" className="text-[#C8C8C2]">
            |
          </span>
          <div className="inline-flex items-center gap-1.5 font-mono tabular-nums">
            <Users className="w-3.5 h-3.5 text-[#5C5E63]" />
            <span>
              {Math.max(1, event.liveViewers)} live viewer
              {Math.max(1, event.liveViewers) === 1 ? '' : 's'}
            </span>
          </div>
        </div>
      </div>

      {liveNotice && (
        <div
          role="status"
          className="bg-white border border-[#D4D4CE] rounded-md px-4 py-3 text-xs text-[#111214] flex items-center justify-between gap-4"
        >
          <span>{liveNotice}</span>
          <button
            type="button"
            onClick={() => setLiveNotice(null)}
            aria-label="Dismiss notice"
            className="text-[#6B6D72] hover:text-[#111214] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Interactive Architectural Venue Seat Map */}
        <section
          aria-label="Interactive venue seat map"
          className="lg:col-span-8 bg-white border border-[#E4E4E0] rounded-lg p-6 sm:p-8"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-[#ECECE8]">
            <div className="flex flex-wrap items-center gap-5 text-xs text-[#45474B]">
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-4 rounded-sm bg-[#F7F7F5] border border-[#9E9FA5] inline-block" />
                <span>Available</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-4 rounded-sm bg-[#D9381E] inline-block" />
                <span>Selected / Your Hold</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-4 rounded-sm bg-[#FEF3C7] border border-[#D97706] inline-flex items-center justify-center text-[10px] font-bold text-[#92400E]">
                  L
                </span>
                <span>Locked by Another</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-4 rounded-sm bg-[#E4E4E0] inline-flex items-center justify-center text-[10px] text-[#7A7C82]">
                  ×
                </span>
                <span>Sold</span>
              </span>
            </div>

            <div className="font-mono tabular-nums text-xs text-[#5C5E63]">
              {hoveredSeat
                ? `${hoveredSeat.label} · ${hoveredSeat.section} · ${formatCurrency(hoveredSeat.unitPriceCents)} (${hoveredSeat.status})`
                : `${event.availableCount} available · ${event.heldCount} held · ${event.soldCount} sold`}
            </div>
          </div>

          {/* Acoustic Stage Header */}
          <div className="mt-7 mb-9 flex flex-col items-center">
            <div className="w-full max-w-[480px] h-10 rounded-b-[100%] bg-[#18191C] text-white flex items-center justify-center text-xs font-medium tracking-[0.22em]">
              STAGE
            </div>
          </div>

          {/* Tiered Seating Rows */}
          <div className="space-y-8 overflow-x-auto pb-2">
            {SECTIONS.map((sec) => (
              <div key={sec.name} className="space-y-2.5 min-w-[540px]">
                <div className="flex items-baseline justify-between px-2">
                  <div className="text-xs font-semibold text-[#111214]">{sec.name}</div>
                  <div className="text-xs text-[#6B6D72]">{sec.subtitle}</div>
                </div>

                <div className="space-y-2">
                  {sec.rows.map((rowLetter) => {
                    const rowSeats = seatMapByRow.get(rowLetter) ?? [];
                    const leftHalf = rowSeats.slice(0, 5);
                    const rightHalf = rowSeats.slice(5);

                    return (
                      <div
                        key={rowLetter}
                        className="flex items-center justify-center gap-4"
                      >
                        <span className="w-5 text-center font-mono text-xs font-medium text-[#6B6D72]">
                          {rowLetter}
                        </span>

                        <div className="flex items-center gap-1.5">
                          {leftHalf.map((seat) => (
                            <SeatButton
                              key={seat.id}
                              seat={seat}
                              isSelected={selectedIds.includes(seat.id)}
                              disabledByActiveHold={Boolean(activeHold)}
                              onToggle={toggleSeatSelection}
                              onHover={setHoveredSeat}
                            />
                          ))}
                        </div>

                        <div className="w-6 text-center text-[10px] text-[#B5B5AF] select-none">
                          ·
                        </div>

                        <div className="flex items-center gap-1.5">
                          {rightHalf.map((seat) => (
                            <SeatButton
                              key={seat.id}
                              seat={seat}
                              isSelected={selectedIds.includes(seat.id)}
                              disabledByActiveHold={Boolean(activeHold)}
                              onToggle={toggleSeatSelection}
                              onHover={setHoveredSeat}
                            />
                          ))}
                        </div>

                        <span className="w-5 text-center font-mono text-xs font-medium text-[#6B6D72]">
                          {rowLetter}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-8 pt-5 border-t border-[#ECECE8] flex flex-wrap items-center justify-between gap-3 text-xs text-[#5C5E63]">
            <span>
              Tip: open this exact URL in a second browser window to watch seat locks propagate in
              real time.
            </span>
            {pricingMetrics && (
              <span className="font-mono tabular-nums text-[#6B6D72]">
                Pricing cache hit rate: {pricingMetrics.cacheHitRate}% ({pricingMetrics.avgDurationUs}µs avg)
              </span>
            )}
          </div>
        </section>

        {/* Right: Contiguous Purchase, 10-Min Hold & Checkout Module */}
        <aside
          aria-label="Booking and checkout panel"
          className="lg:col-span-4 bg-white border border-[#E4E4E0] rounded-lg p-6 lg:sticky lg:top-24 space-y-5"
        >
          {actionError && (
            <div
              role="alert"
              className="border border-[#DC2626]/30 bg-[#FEF2F2] text-[#991B1B] rounded-md px-3.5 py-2.5 text-xs leading-relaxed"
            >
              {actionError}
            </div>
          )}

          {/* Stage 3: Confirmed Purchase Receipt */}
          {completedReceipt ? (
            <div className="space-y-5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-full bg-[#16A34A]/10 text-[#15803D] flex items-center justify-center shrink-0">
                  <Check className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#111214]">
                    Booking Confirmed
                  </h2>
                  <p className="text-xs text-[#5C5E63] font-mono mt-0.5">
                    {completedReceipt.reference} · {completedReceipt.paymentRef}
                  </p>
                </div>
              </div>

              <div className="border-t border-b border-[#ECECE8] py-4 space-y-2.5">
                <div className="text-xs font-medium text-[#111214]">
                  Checkout Validation Pipeline
                </div>
                {completedReceipt.validationTrace.map((step) => (
                  <div key={step.step} className="text-xs flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium text-[#111214]">{step.step}</div>
                      <div className="text-[#5C5E63]">{step.detail}</div>
                    </div>
                    <span className="font-mono tabular-nums text-[#15803D] shrink-0">
                      {step.durationMs}ms
                    </span>
                  </div>
                ))}
              </div>

              <div className="text-xs text-[#5C5E63]">
                Outbox event <span className="font-mono text-[#111214]">BOOKING_PAID</span>{' '}
                dispatched to Email Receipt, Ticket Pass Builder, and Organizer Dashboard observers.
              </div>

              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => onOpenTicket(completedReceipt.ticket)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#111214] hover:bg-[#2A2C30] rounded-md transition-colors cursor-pointer"
                >
                  <Ticket className="w-4 h-4" />
                  <span>Open Digital Ticket Pass</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCompletedReceipt(null)}
                  className="w-full px-4 py-2 text-xs font-medium text-[#45474B] hover:text-[#111214] cursor-pointer"
                >
                  Select more seats
                </button>
              </div>
            </div>
          ) : activeHold ? (
            /* Stage 2: Active 10-Minute Seat Hold & Checkout */
            <div className="space-y-5">
              <div className="flex items-center justify-between border-b border-[#ECECE8] pb-4">
                <div>
                  <div className="text-xs font-medium text-[#D9381E]">Active Seat Hold</div>
                  <div className="font-mono text-xs text-[#5C5E63] mt-0.5">
                    {activeHold.reference}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 font-mono tabular-nums text-lg font-semibold text-[#111214]">
                  <Clock className="w-4 h-4 text-[#D9381E]" />
                  <span>{formatCountdown(activeHold.holdExpiresAt, nowMs)}</span>
                </div>
              </div>

              <div className="space-y-2">
                {activeHold.seats.map((s) => (
                  <div
                    key={s.seatId}
                    className="flex items-center justify-between text-sm py-1"
                  >
                    <div>
                      <span className="font-mono font-semibold text-[#111214]">{s.label}</span>
                      <span className="ml-2 text-xs text-[#5C5E63]">{s.section}</span>
                    </div>
                    <span className="font-mono tabular-nums text-[#111214]">
                      {formatCurrency(s.priceCents)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="border-t border-[#ECECE8] pt-3 space-y-1.5 text-xs">
                <div className="flex justify-between text-[#5C5E63]">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums">
                    {formatCurrency(activeHold.subtotalCents)}
                  </span>
                </div>
                <div className="flex justify-between text-[#5C5E63]">
                  <span>Box office fee (8%)</span>
                  <span className="font-mono tabular-nums">
                    {formatCurrency(activeHold.feeCents)}
                  </span>
                </div>
                <div className="flex justify-between text-sm font-semibold text-[#111214] pt-1.5 border-t border-[#ECECE8]">
                  <span>Total due</span>
                  <span className="font-mono tabular-nums">
                    {formatCurrency(activeHold.totalCents)}
                  </span>
                </div>
              </div>

              {/* Adapter & Factory Payment Gateway Selector */}
              <div className="space-y-3 pt-1">
                <div className="text-xs font-medium text-[#111214]">Payment Gateway</div>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#EFEFEB] rounded-md">
                  <button
                    type="button"
                    onClick={() => setPaymentProvider('stripe_test')}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                      paymentProvider === 'stripe_test'
                        ? 'bg-white text-[#111214] shadow-xs'
                        : 'text-[#5C5E63] hover:text-[#111214]'
                    }`}
                  >
                    Stripe (Test)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentProvider('sandbox_instant')}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                      paymentProvider === 'sandbox_instant'
                        ? 'bg-white text-[#111214] shadow-xs'
                        : 'text-[#5C5E63] hover:text-[#111214]'
                    }`}
                  >
                    Sandbox Fake
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="card-last4"
                    className="block text-xs text-[#5C5E63] mb-1"
                  >
                    Test card last 4 digits
                  </label>
                  <div className="relative">
                    <CreditCard className="w-4 h-4 text-[#6B6D72] absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      id="card-last4"
                      type="text"
                      maxLength={4}
                      value={cardLast4}
                      onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      className="w-full pl-9 pr-3 py-2 font-mono text-sm bg-white border border-[#D4D4CE] rounded-md text-[#111214] focus:outline-none focus:border-[#111214]"
                    />
                  </div>
                  <p className="mt-1.5 text-[11px] text-[#6B6D72]">
                    Use <span className="font-mono">4242</span> to succeed,{' '}
                    <span className="font-mono">0002</span> to test gateway decline, or{' '}
                    <span className="font-mono">9999</span> to trigger the Fraud Validator.
                  </p>
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleCheckout}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-[#D9381E] hover:bg-[#BC2E17] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {actionBusy
                      ? 'Validating & Paying...'
                      : `Pay ${formatCurrency(activeHold.totalCents)}`}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleReleaseHold}
                  className="w-full px-4 py-2 text-xs font-medium text-[#5C5E63] hover:text-[#111214] border border-[#E4E4E0] rounded-md transition-colors cursor-pointer"
                >
                  Cancel & Release Seats
                </button>
              </div>
            </div>
          ) : (
            /* Stage 1: Seat Selection Summary */
            <div className="space-y-5">
              <div className="border-b border-[#ECECE8] pb-4">
                <h2 className="font-display text-lg font-semibold text-[#111214]">
                  Your Selection
                </h2>
                <p className="mt-1 text-xs text-[#5C5E63]">
                  Select up to 6 available seats to lock them exclusively for 10 minutes.
                </p>
              </div>

              {selectedSeats.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#6B6D72] space-y-2">
                  <p>Click any open seat on the map to begin.</p>
                  <p className="text-[11px]">
                    Active rule: <span className="text-[#111214]">{event.pricingStrategyName}</span>
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-2.5 max-h-56 overflow-y-auto">
                    {selectedSeats.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between text-sm py-1 border-b border-[#F2F2EE] last:border-b-0"
                      >
                        <div>
                          <span className="font-mono font-semibold text-[#111214]">
                            {s.label}
                          </span>
                          <span className="ml-2 text-xs text-[#5C5E63]">{s.section}</span>
                          <div className="text-[11px] text-[#6B6D72]">{s.adjustmentLabel}</div>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono tabular-nums font-medium text-[#111214]">
                            {formatCurrency(s.unitPriceCents)}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleSeatSelection(s)}
                            aria-label={`Remove seat ${s.label}`}
                            className="text-[#86888D] hover:text-[#111214] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="border-t border-[#ECECE8] pt-3 space-y-1.5 text-xs">
                    <div className="flex justify-between text-[#5C5E63]">
                      <span>
                        Subtotal ({selectedSeats.length} seat
                        {selectedSeats.length === 1 ? '' : 's'})
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatCurrency(selectedSubtotal)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#5C5E63]">
                      <span>Box office fee (8%)</span>
                      <span className="font-mono tabular-nums">
                        {formatCurrency(selectedFee)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm font-semibold text-[#111214] pt-2 border-t border-[#ECECE8]">
                      <span>Estimated total</span>
                      <span className="font-mono tabular-nums">
                        {formatCurrency(selectedTotal)}
                      </span>
                    </div>
                  </div>
                </>
              )}

              <button
                type="button"
                disabled={actionBusy || selectedSeats.length === 0}
                onClick={handleHoldSeats}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-[#D9381E] hover:bg-[#BC2E17] disabled:bg-[#C8C8C2] disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {!user
                    ? `Sign in to Hold Seats (${String(Math.floor(holdDurationSeconds / 60)).padStart(2, '0')}:${String(holdDurationSeconds % 60).padStart(2, '0')})`
                    : actionBusy
                      ? 'Locking Seats...'
                      : `Hold Seats for ${String(Math.floor(holdDurationSeconds / 60)).padStart(2, '0')}:${String(holdDurationSeconds % 60).padStart(2, '0')}`}
                </span>
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

interface SeatButtonProps {
  seat: SeatItem;
  isSelected: boolean;
  disabledByActiveHold: boolean;
  onToggle: (seat: SeatItem) => void;
  onHover: (seat: SeatItem | null) => void;
}

function SeatButton({
  seat,
  isSelected,
  disabledByActiveHold,
  onToggle,
  onHover,
}: SeatButtonProps) {
  const isSold = seat.status === 'SOLD';
  const isHeldByOther = seat.status === 'HELD' && !seat.isHeldByCurrentUser;
  const isHeldByMe = seat.status === 'HELD' && seat.isHeldByCurrentUser;
  const clickable = seat.status === 'AVAILABLE' && !disabledByActiveHold;

  let classes =
    'w-9 h-9 rounded-sm font-mono text-[11px] font-medium flex items-center justify-center transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D9381E] ';

  if (isSold) {
    classes += 'bg-[#E4E4E0] text-[#86888D] cursor-not-allowed';
  } else if (isHeldByMe) {
    classes += 'bg-[#D9381E] text-white ring-2 ring-[#D9381E]/35 cursor-default';
  } else if (isHeldByOther) {
    classes += 'bg-[#FEF3C7] border border-[#D97706] text-[#92400E] cursor-not-allowed';
  } else if (isSelected) {
    classes += 'bg-[#D9381E] text-white scale-[1.04] cursor-pointer';
  } else {
    classes += clickable
      ? 'bg-[#F7F7F5] border border-[#B5B5AF] text-[#111214] hover:border-[#111214] hover:bg-white cursor-pointer'
      : 'bg-[#F7F7F5] border border-[#D4D4CE] text-[#86888D] cursor-not-allowed';
  }

  return (
    <button
      type="button"
      disabled={!clickable}
      onClick={() => onToggle(seat)}
      onMouseEnter={() => onHover(seat)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(seat)}
      onBlur={() => onHover(null)}
      aria-label={`Seat ${seat.label}, ${seat.section}, ${formatCurrency(seat.unitPriceCents)}, ${
        isHeldByMe ? 'held by you' : isHeldByOther ? 'held by another buyer' : seat.status.toLowerCase()
      }`}
      aria-pressed={isSelected}
      className={classes}
    >
      {isSold ? '×' : isHeldByOther ? 'L' : seat.seatNumber}
    </button>
  );
}
