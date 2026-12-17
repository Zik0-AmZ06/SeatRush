import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, ShieldAlert, Ticket } from 'lucide-react';
import type { AppUser, TicketPass, UserBookingRecord } from '../types.ts';
import { authFetch } from '../lib/firebase.ts';
import {
  formatCountdown,
  formatCurrency,
  formatEventDate,
  formatShortTimestamp,
} from '../lib/format.ts';

interface MyTicketsViewProps {
  user: AppUser | null;
  onSignIn: () => void;
  onResumeEvent: (eventId: number) => void;
  onOpenTicket: (ticket: TicketPass) => void;
}

export function MyTicketsView({
  user,
  onSignIn,
  onResumeEvent,
  onOpenTicket,
}: MyTicketsViewProps) {
  const [bookings, setBookings] = useState<UserBookingRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guardCheckResult, setGuardCheckResult] = useState<{
    bookingId: number;
    message: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadBookings = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/my/bookings');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load bookings.');
      setBookings(data.bookings ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bookings.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadBookings();
  }, [loadBookings]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const handleCancelHold = async (bookingId: number) => {
    try {
      const res = await authFetch(`/api/bookings/${bookingId}/cancel`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not cancel booking.');
      await loadBookings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel booking.');
    }
  };

  const handleVerifyIllegalTransition = async (
    bookingId: number,
    fromState: string,
    targetState: string,
  ) => {
    try {
      const res = await authFetch('/api/bookings/verify-transition', {
        method: 'POST',
        body: JSON.stringify({ from: fromState, to: targetState }),
      });
      const data = await res.json();
      setGuardCheckResult({
        bookingId,
        message: `HTTP ${res.status} — ${data.error || 'Transition rejected.'}`,
      });
    } catch (err) {
      setGuardCheckResult({
        bookingId,
        message: err instanceof Error ? err.message : 'Verification failed.',
      });
    }
  };

  if (!user) {
    return (
      <div className="max-w-[1280px] mx-auto px-6 py-16">
        <div className="bg-white border border-[#E4E4E0] rounded-lg p-10 max-w-xl">
          <h1 className="font-display text-2xl font-bold text-[#111214]">
            Your Tickets & Active Holds
          </h1>
          <p className="mt-2 text-sm text-[#5C5E63] leading-relaxed">
            Sign in with Google to view your 10-minute seat holds, complete checkout, and open
            your verified admission passes.
          </p>
          <button
            type="button"
            onClick={onSignIn}
            className="mt-6 px-5 py-2.5 text-sm font-semibold text-white bg-[#111214] hover:bg-[#2A2C30] rounded-md transition-colors cursor-pointer"
          >
            Sign in with Google
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1280px] mx-auto px-6 py-10 space-y-8">
      <div className="border-b border-[#E4E4E0] pb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-[#111214]">
            My Tickets & Holds
          </h1>
          <p className="mt-1 text-sm text-[#5C5E63]">
            Signed in as {user.email} · Booking lifecycle enforced by State Machine
          </p>
        </div>
      </div>

      {error && (
        <div className="bg-[#FEF2F2] border border-[#DC2626]/30 text-[#991B1B] rounded-md px-4 py-3 text-xs">
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="h-36 bg-[#EBEBE6] rounded-lg animate-pulse" />
          ))}
        </div>
      ) : bookings.length === 0 ? (
        <div className="bg-white border border-[#E4E4E0] rounded-lg p-12 text-center">
          <h2 className="font-display text-lg font-semibold text-[#111214]">
            No bookings yet
          </h2>
          <p className="mt-1.5 text-sm text-[#5C5E63]">
            Pick seats on any live event map to lock a 10-minute hold or purchase tickets.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {bookings.map((b) => {
            const isHeld = b.state === 'HELD';
            const isPaid = b.state === 'PAID';
            const illegalTarget = isPaid ? 'CANCELLED' : 'PAID';

            return (
              <article
                key={b.id}
                className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-4"
              >
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div>
                    <div className="text-xs text-[#6B6D72] flex flex-wrap items-center gap-2 font-mono">
                      <span className="font-semibold text-[#111214]">{b.reference}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          isPaid
                            ? 'text-[#15803D] font-semibold'
                            : isHeld
                              ? 'text-[#D9381E] font-semibold'
                              : 'text-[#6B6D72]'
                        }
                      >
                        State: {b.state}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Created {formatShortTimestamp(b.createdAt)}</span>
                    </div>

                    <h2 className="mt-2 font-display text-xl font-semibold text-[#111214]">
                      {b.eventTitle}
                    </h2>
                    <p className="mt-1 text-xs text-[#5C5E63]">
                      {b.eventVenue}, {b.eventCity} · {formatEventDate(b.eventDate)}
                    </p>
                  </div>

                  <div className="text-left md:text-right shrink-0">
                    <div className="font-mono tabular-nums text-lg font-semibold text-[#111214]">
                      {formatCurrency(b.totalCents)}
                    </div>
                    <div className="text-xs text-[#5C5E63] mt-0.5">
                      Seats: {b.seats.map((s) => s.label).join(', ')}
                    </div>
                    {isHeld && (
                      <div className="mt-1 font-mono tabular-nums text-xs text-[#D9381E] font-medium">
                        Expires in {formatCountdown(b.holdExpiresAt, nowMs)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-4 border-t border-[#ECECE8] flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-[#6B6D72]">
                    Pricing rule: <span className="text-[#111214]">{b.pricingStrategyUsed}</span>
                    {b.paymentProvider && (
                      <>
                        {' · '}Provider: <span className="text-[#111214]">{b.paymentProvider}</span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {isHeld && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleCancelHold(b.id)}
                          className="px-3.5 py-2 text-xs font-medium text-[#5C5E63] hover:text-[#111214] border border-[#D4D4CE] rounded-md cursor-pointer"
                        >
                          Cancel Hold
                        </button>
                        <button
                          type="button"
                          onClick={() => onResumeEvent(b.eventId)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#D9381E] hover:bg-[#BC2E17] rounded-md cursor-pointer"
                        >
                          <span>Resume Checkout</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}

                    {isPaid && b.ticket && (
                      <button
                        type="button"
                        onClick={() => onOpenTicket(b.ticket!)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#111214] hover:bg-[#2A2C30] rounded-md cursor-pointer"
                      >
                        <Ticket className="w-3.5 h-3.5" />
                        <span>View Ticket Pass</span>
                      </button>
                    )}

                    {!isHeld && (
                      <button
                        type="button"
                        onClick={() =>
                          handleVerifyIllegalTransition(b.id, b.state, illegalTarget)
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#45474B] hover:text-[#111214] border border-[#E4E4E0] rounded-md cursor-pointer"
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Test Illegal {b.state} → {illegalTarget}</span>
                      </button>
                    )}
                  </div>
                </div>

                {guardCheckResult && guardCheckResult.bookingId === b.id && (
                  <div className="bg-[#F7F7F5] border border-[#D4D4CE] rounded-md px-3.5 py-2.5 text-xs font-mono text-[#111214]">
                    {guardCheckResult.message}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
