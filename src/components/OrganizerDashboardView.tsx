import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AppUser,
  OrganizerDashboardData,
  PricingStrategyCode,
} from '../types.ts';
import { authFetch } from '../lib/firebase.ts';
import { formatCurrency, formatShortTimestamp } from '../lib/format.ts';
import { useSeatRushSocket } from '../hooks/useSeatRushSocket.ts';

interface OrganizerDashboardViewProps {
  user: AppUser | null;
  onSignIn: () => void;
  onPricingChanged: () => void;
}

const ADRS = [
  {
    id: 'ADR-01',
    pattern: 'Modular Monolith vs. Microservices',
    decision: 'Modular domain boundaries inside a single deployable server with PostgreSQL.',
    rationale:
      'Seat locking and outbox writes must share one ACID transaction. Distributed 2PC across microservices would add network latency and failure modes with zero solo-team benefit.',
  },
  {
    id: 'ADR-02',
    pattern: 'State Pattern (Booking Lifecycle)',
    decision: 'Explicit transition table: HELD → PAID | CANCELLED | EXPIRED.',
    rationale:
      'Replaced sprawling conditional checks across checkout, expiry, and cancellation handlers. Terminal states (PAID, EXPIRED, CANCELLED) reject illegal transitions with HTTP 409.',
  },
  {
    id: 'ADR-03',
    pattern: 'Strategy + Decorator (Pricing)',
    decision: 'Swappable pricing strategies wrapped in Caching and Metrics decorators.',
    rationale:
      'Organizers hot-swap Early Bird, VIP Priority, or Demand-Based pricing without modifying booking transactions. Caching and latency timing stay cleanly decoupled from calculation math.',
  },
  {
    id: 'ADR-04',
    pattern: 'Chain of Responsibility + Adapter/Factory',
    decision: 'Sequential checkout validators + unified PaymentGateway behind a Factory.',
    rationale:
      'Seat availability, per-event limits, and fraud screening execute in deterministic order with an audit trace. Stripe Test Mode and Sandbox providers swap cleanly without leaking SDK types.',
  },
  {
    id: 'ADR-05',
    pattern: 'Transactional Outbox + Observer + Builder',
    decision: 'Persist outbox_events inside the booking transaction; fan out to Observers.',
    rationale:
      'Guarantees zero lost BOOKING_PAID events even if email or WebSocket broadcast fails mid-flight. TicketPassBuilder assembles immutable, SHA-256-signed passes from validated booking data.',
  },
];

export function OrganizerDashboardView({
  user,
  onSignIn,
  onPricingChanged,
}: OrganizerDashboardViewProps) {
  const [subTab, setSubTab] = useState<'sales' | 'outbox' | 'decisions'>('sales');
  const [data, setData] = useState<OrganizerDashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savingEventId, setSavingEventId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    if (!user) return;
    setLoading((prev) => (data ? prev : true));
    try {
      const res = await authFetch('/api/dashboard/overview');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load sales dashboard.');
      setData(json);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sales dashboard.');
    } finally {
      setLoading(false);
    }
  }, [user, data]);

  useEffect(() => {
    loadDashboard();
  }, [user?.uid]);

  const { connected } = useSeatRushSocket({
    subscribeDashboard: true,
    onMessage: (msg) => {
      if (msg.type === 'dashboard:updated' || msg.type === 'concurrency:completed') {
        loadDashboard();
      }
    },
  });

  const handleStrategyChange = async (
    eventId: number,
    pricingStrategy: PricingStrategyCode,
  ) => {
    setSavingEventId(eventId);
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch(`/api/organizer/events/${eventId}/pricing`, {
        method: 'PATCH',
        body: JSON.stringify({ pricingStrategy }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not swap pricing strategy.');
      setNotice(
        `Swapped pricing rule to "${json.strategy.name}". Decorator cache invalidated and live seat maps refreshed.`,
      );
      await loadDashboard();
      onPricingChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update pricing strategy.');
    } finally {
      setSavingEventId(null);
    }
  };

  if (!user) {
    return (
      <div className="max-w-[1280px] mx-auto px-6 py-16">
        <div className="bg-white border border-[#E4E4E0] rounded-lg p-10 max-w-xl">
          <h1 className="font-display text-2xl font-bold text-[#111214]">
            Organizer Sales Dashboard
          </h1>
          <p className="mt-2 text-sm text-[#5C5E63] leading-relaxed">
            Sign in with Google to monitor live ticket sales, swap event pricing strategies, and
            inspect the Transactional Outbox observer stream.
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
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#E4E4E0] pb-5">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-[#111214]">
            Organizer Sales Dashboard
          </h1>
          <p className="mt-1 text-xs text-[#5C5E63] flex flex-wrap items-center gap-2">
            <span>Role: {user.role}</span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5 font-mono">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  connected ? 'bg-[#16A34A]' : 'bg-[#D97706]'
                }`}
              />
              {connected ? 'Live observer feed connected' : 'Reconnecting'}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#EBEBE6] rounded-md shrink-0">
          {(
            [
              { id: 'sales', label: 'Sales & Pricing' },
              { id: 'outbox', label: 'Outbox & Observers' },
              { id: 'decisions', label: 'Architecture ADRs' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === tab.id
                  ? 'bg-white text-[#111214] shadow-xs'
                  : 'text-[#5C5E63] hover:text-[#111214]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="bg-[#FEF2F2] border border-[#DC2626]/30 text-[#991B1B] rounded-md px-4 py-3 text-xs">
          {error}
        </div>
      )}

      {notice && (
        <div className="bg-white border border-[#D4D4CE] text-[#111214] rounded-md px-4 py-3 text-xs">
          {notice}
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-[#EBEBE6] rounded-lg animate-pulse" />
          ))}
        </div>
      ) : data ? (
        <>
          {/* Full-width 4-column KPI Strip */}
          <section
            aria-label="Key sales metrics"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6"
          >
            <div className="bg-white border border-[#E4E4E0] rounded-lg p-5">
              <div className="text-xs text-[#6B6D72]">Gross Box Office Revenue</div>
              <div className="mt-2 font-mono tabular-nums text-2xl font-bold text-[#111214]">
                {formatCurrency(data.kpis.grossRevenueCents)}
              </div>
              <div className="mt-1 text-xs text-[#5C5E63] font-mono tabular-nums">
                {data.kpis.paidOrders} settled orders
              </div>
            </div>

            <div className="bg-white border border-[#E4E4E0] rounded-lg p-5">
              <div className="text-xs text-[#6B6D72]">Tickets Sold</div>
              <div className="mt-2 font-mono tabular-nums text-2xl font-bold text-[#111214]">
                {data.kpis.ticketsSold}
              </div>
              <div className="mt-1 text-xs text-[#5C5E63] font-mono tabular-nums">
                {data.kpis.sellThroughPct}% total venue capacity
              </div>
            </div>

            <div className="bg-white border border-[#E4E4E0] rounded-lg p-5">
              <div className="text-xs text-[#6B6D72]">Active 10-Min Holds</div>
              <div className="mt-2 font-mono tabular-nums text-2xl font-bold text-[#D9381E]">
                {data.kpis.activeHolds}
              </div>
              <div className="mt-1 text-xs text-[#5C5E63] font-mono tabular-nums">
                {data.kpis.activeHoldBookings} in-flight checkouts
              </div>
            </div>

            <div className="bg-white border border-[#E4E4E0] rounded-lg p-5">
              <div className="text-xs text-[#6B6D72]">Pricing Cache Decorator</div>
              <div className="mt-2 font-mono tabular-nums text-2xl font-bold text-[#111214]">
                {data.pricingMetrics.cacheHitRate}%
              </div>
              <div className="mt-1 text-xs text-[#5C5E63] font-mono tabular-nums">
                {data.pricingMetrics.totalQuotes} quotes · {data.pricingMetrics.avgDurationUs}µs avg
              </div>
            </div>
          </section>

          {subTab === 'sales' && (
            <div className="space-y-8">
              {/* Charts Row */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 bg-white border border-[#E4E4E0] rounded-lg p-6">
                  <h2 className="font-display text-base font-semibold text-[#111214]">
                    Revenue by Event (USD)
                  </h2>
                  <p className="text-xs text-[#5C5E63] mt-0.5">
                    Live settled revenue aggregated directly from PostgreSQL bookings.
                  </p>
                  <div className="mt-5 h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={data.eventBreakdown}
                        margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#ECECE8" vertical={false} />
                        <XAxis
                          dataKey="shortTitle"
                          tick={{ fontSize: 11, fill: '#5C5E63' }}
                          axisLine={{ stroke: '#E4E4E0' }}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fontSize: 11, fill: '#5C5E63' }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(v) => `$${v}`}
                        />
                        <Tooltip
                          formatter={(value: unknown) => [`$${Number(value).toLocaleString()}`, 'Revenue']}
                          contentStyle={{
                            borderRadius: 6,
                            border: '1px solid #D4D4CE',
                            fontSize: 12,
                          }}
                        />
                        <Bar dataKey="revenueDollars" fill="#111214" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </section>

                <section className="lg:col-span-5 bg-white border border-[#E4E4E0] rounded-lg p-6 flex flex-col justify-between">
                  <div>
                    <h2 className="font-display text-base font-semibold text-[#111214]">
                      Sell-Through by Section Tier
                    </h2>
                    <p className="text-xs text-[#5C5E63] mt-0.5">
                      Occupancy across all venues grouped by seating tier.
                    </p>

                    <div className="mt-6 space-y-5">
                      {data.sectionStats.map((sec) => (
                        <div key={sec.section} className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-[#111214]">{sec.section}</span>
                            <span className="font-mono tabular-nums text-[#5C5E63]">
                              {sec.sold} sold · {sec.held} held · {sec.sellThroughPct}%
                            </span>
                          </div>
                          <div className="h-2 bg-[#EFEFEB] rounded-full overflow-hidden">
                            <div
                              className="h-full bg-[#D9381E] transition-all duration-300"
                              style={{ width: `${sec.sellThroughPct}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mt-6 pt-4 border-t border-[#ECECE8] text-xs text-[#5C5E63] flex justify-between font-mono tabular-nums">
                    <span>Cache Hits: {data.pricingMetrics.cacheHits}</span>
                    <span>Cache Misses: {data.pricingMetrics.cacheMisses}</span>
                  </div>
                </section>
              </div>

              {/* Strategy Pattern Live Switcher */}
              <section className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-4">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#111214]">
                    Dynamic Pricing Rules (Strategy Pattern)
                  </h2>
                  <p className="text-xs text-[#5C5E63] mt-0.5">
                    Swap any event&apos;s active pricing rule without touching booking code. Live
                    seat maps update immediately over WebSockets.
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E4E0] text-[#6B6D72]">
                        <th className="py-2.5 pr-4 font-medium">Event</th>
                        <th className="py-2.5 pr-4 font-medium">Occupancy</th>
                        <th className="py-2.5 pr-4 text-right font-medium">Revenue</th>
                        <th className="py-2.5 font-medium">Active Pricing Strategy</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F2F2EE]">
                      {data.eventBreakdown.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-3 pr-4">
                            <div className="font-medium text-[#111214]">{ev.title}</div>
                            <div className="text-[#6B6D72]">
                              {ev.venue}, {ev.city}
                            </div>
                          </td>
                          <td className="py-3 pr-4 font-mono tabular-nums text-[#45474B]">
                            {ev.sold}/{ev.totalSeats} ({ev.sellThroughPct}%)
                          </td>
                          <td className="py-3 pr-4 text-right font-mono tabular-nums font-medium text-[#111214]">
                            {formatCurrency(ev.revenueCents)}
                          </td>
                          <td className="py-3">
                            <select
                              aria-label={`Pricing strategy for ${ev.title}`}
                              disabled={savingEventId === ev.id || user.role !== 'organizer'}
                              value={ev.pricingStrategy}
                              onChange={(e) =>
                                handleStrategyChange(
                                  ev.id,
                                  e.target.value as PricingStrategyCode,
                                )
                              }
                              className="px-3 py-1.5 text-xs bg-white border border-[#D4D4CE] rounded-md text-[#111214] disabled:opacity-60 focus:outline-none focus:border-[#111214]"
                            >
                              {data.availableStrategies.map((st) => (
                                <option key={st.code} value={st.code}>
                                  {st.name}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Recent Bookings Ledger */}
              <section className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-4">
                <h2 className="font-display text-lg font-semibold text-[#111214]">
                  Recent Bookings Ledger
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E4E0] text-[#6B6D72]">
                        <th className="py-2.5 pr-4 font-medium">Reference</th>
                        <th className="py-2.5 pr-4 font-medium">Event</th>
                        <th className="py-2.5 pr-4 font-medium">Buyer</th>
                        <th className="py-2.5 pr-4 font-medium">State</th>
                        <th className="py-2.5 pr-4 font-medium">Provider</th>
                        <th className="py-2.5 text-right font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F2F2EE]">
                      {data.recentBookings.map((b) => (
                        <tr key={b.id} className="hover:bg-[#FAFAF8]">
                          <td className="py-2.5 pr-4 font-mono font-medium text-[#111214]">
                            {b.reference}
                          </td>
                          <td className="py-2.5 pr-4 text-[#111214]">{b.eventTitle}</td>
                          <td className="py-2.5 pr-4 text-[#5C5E63]">{b.buyerEmail}</td>
                          <td className="py-2.5 pr-4 font-mono font-medium text-[#111214]">
                            {b.state}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-[#5C5E63]">
                            {b.paymentProvider ?? '—'}
                          </td>
                          <td className="py-2.5 text-right font-mono tabular-nums font-medium text-[#111214]">
                            {formatCurrency(b.totalCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {subTab === 'outbox' && (
            <section className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#111214]">
                  Transactional Outbox & Observer Fan-Out
                </h2>
                <p className="text-xs text-[#5C5E63] mt-0.5">
                  Domain events are inserted atomically in the same PostgreSQL transaction as the
                  booking mutation, then fanned out to Email, Ticket Builder, and Dashboard
                  observers.
                </p>
              </div>

              <div className="divide-y divide-[#ECECE8]">
                {data.outboxStream.map((ev) => (
                  <div key={ev.id} className="py-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-mono">
                        <span className="font-semibold text-[#111214]">{ev.eventType}</span>
                        <span aria-hidden="true" className="text-[#B5B5AF]">
                          ·
                        </span>
                        <span className="text-[#5C5E63]">
                          Outbox #{ev.id} (Booking #{ev.aggregateId})
                        </span>
                        <span aria-hidden="true" className="text-[#B5B5AF]">
                          ·
                        </span>
                        <span className="text-[#15803D] font-medium">{ev.status}</span>
                      </div>
                      <span className="font-mono tabular-nums text-[#6B6D72]">
                        {formatShortTimestamp(ev.createdAt)}
                      </span>
                    </div>

                    {ev.observersDispatched.length > 0 && (
                      <div className="pl-3 space-y-1 text-xs text-[#45474B]">
                        {ev.observersDispatched.map((obs, idx) => (
                          <div key={idx}>
                            <span className="font-mono text-[#111214]">{obs.observer}</span>
                            <span className="text-[#6B6D72]"> — {obs.summary}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {subTab === 'decisions' && (
            <section className="bg-white border border-[#E4E4E0] rounded-lg divide-y divide-[#ECECE8]">
              {ADRS.map((adr) => (
                <div key={adr.id} className="p-6 grid grid-cols-1 md:grid-cols-12 gap-4">
                  <div className="md:col-span-4">
                    <div className="font-mono text-xs text-[#D9381E] font-medium">{adr.id}</div>
                    <h3 className="mt-1 font-display text-base font-semibold text-[#111214]">
                      {adr.pattern}
                    </h3>
                  </div>
                  <div className="md:col-span-8 space-y-1.5 text-sm">
                    <div className="font-medium text-[#111214]">{adr.decision}</div>
                    <p className="text-[#5C5E63] leading-relaxed">{adr.rationale}</p>
                  </div>
                </div>
              ))}
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}
