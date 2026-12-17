import { useCallback, useEffect, useState } from 'react';
import { Play, ShieldCheck } from 'lucide-react';
import type {
  AppUser,
  ConcurrencyLiveResult,
  ConcurrencyRunRecord,
  EventSummary,
  SeatItem,
} from '../types.ts';
import { authFetch, optionalAuthFetch } from '../lib/firebase.ts';
import { formatShortTimestamp } from '../lib/format.ts';

interface ConcurrencyLabViewProps {
  events: EventSummary[];
  user: AppUser | null;
  onRequireSignIn: () => void;
  onInspectSeatMap: (eventId: number) => void;
}

export function ConcurrencyLabView({
  events,
  user,
  onRequireSignIn,
  onInspectSeatMap,
}: ConcurrencyLabViewProps) {
  const [selectedEventId, setSelectedEventId] = useState<number>(events[0]?.id ?? 1);
  const [availableSeats, setAvailableSeats] = useState<SeatItem[]>([]);
  const [selectedSeatId, setSelectedSeatId] = useState<number | ''>('');
  const [contenders, setContenders] = useState<number>(500);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveResult, setLiveResult] = useState<ConcurrencyLiveResult | null>(null);
  const [history, setHistory] = useState<ConcurrencyRunRecord[]>([]);

  useEffect(() => {
    if (events.length > 0 && !events.some((e) => e.id === selectedEventId)) {
      setSelectedEventId(events[0].id);
    }
  }, [events, selectedEventId]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch('/api/concurrency/runs');
      const data = await res.json();
      if (res.ok) {
        setHistory(data.runs ?? []);
      }
    } catch {
      // Ignore transient load errors
    }
  }, []);

  const loadEventSeats = useCallback(async () => {
    if (!selectedEventId) return;
    try {
      const res = await optionalAuthFetch(`/api/events/${selectedEventId}/seats`);
      const data = await res.json();
      if (res.ok) {
        const open = (data.seats as SeatItem[]).filter((s) => s.status === 'AVAILABLE');
        setAvailableSeats(open);
        setSelectedSeatId(open[0]?.id ?? '');
      }
    } catch {
      // Ignore transient errors
    }
  }, [selectedEventId]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    loadEventSeats();
  }, [loadEventSeats]);

  const handleRunRace = async () => {
    if (!user) {
      onRequireSignIn();
      return;
    }

    setRunning(true);
    setError(null);
    try {
      const res = await authFetch('/api/concurrency/run', {
        method: 'POST',
        body: JSON.stringify({
          eventId: selectedEventId,
          seatId: selectedSeatId || undefined,
          contenders,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Concurrency race failed.');
      }
      setLiveResult(data);
      await Promise.all([loadHistory(), loadEventSeats()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Concurrency race failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="max-w-[1280px] mx-auto px-6 py-10 space-y-10">
      <div className="max-w-3xl">
        <p className="text-xs font-medium text-[#D9381E]">
          Double-Booking Invariant Verification
        </p>
        <h1
          className="mt-2 font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#111214]"
          style={{ textWrap: 'balance' }}
        >
          500 users fight for one seat. Exactly one wins.
        </h1>
        <p className="mt-3 text-[15px] leading-relaxed text-[#45474B]">
          Each run fires real parallel PostgreSQL conditional updates with optimistic version
          checks against a single seat row. The winning transaction acquires a 20-second lock and
          broadcasts live over WebSockets; all 499 losing contenders fail cleanly with HTTP 409.
        </p>
      </div>

      {/* Controls Bar */}
      <section className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
          <div>
            <label
              htmlFor="race-event"
              className="block text-xs font-medium text-[#5C5E63] mb-1.5"
            >
              Target Event
            </label>
            <select
              id="race-event"
              value={selectedEventId}
              onChange={(e) => setSelectedEventId(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm bg-white border border-[#D4D4CE] rounded-md text-[#111214] focus:outline-none focus:border-[#111214]"
            >
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="race-seat"
              className="block text-xs font-medium text-[#5C5E63] mb-1.5"
            >
              Contested Seat ({availableSeats.length} open)
            </label>
            <select
              id="race-seat"
              value={selectedSeatId}
              onChange={(e) => setSelectedSeatId(Number(e.target.value))}
              className="w-full px-3 py-2 font-mono text-sm bg-white border border-[#D4D4CE] rounded-md text-[#111214] focus:outline-none focus:border-[#111214]"
            >
              {availableSeats.slice(0, 25).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label} — {s.section}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="race-contenders"
              className="block text-xs font-medium text-[#5C5E63] mb-1.5"
            >
              Simultaneous Contenders
            </label>
            <div
              id="race-contenders"
              className="grid grid-cols-3 gap-1 p-1 bg-[#EFEFEB] rounded-md"
            >
              {[100, 250, 500].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setContenders(n)}
                  className={`py-1.5 font-mono text-xs font-medium rounded transition-colors cursor-pointer ${
                    contenders === n
                      ? 'bg-white text-[#111214] shadow-xs'
                      : 'text-[#5C5E63] hover:text-[#111214]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div>
            <button
              type="button"
              disabled={running || availableSeats.length === 0}
              onClick={handleRunRace}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#D9381E] hover:bg-[#BC2E17] disabled:bg-[#C8C8C2] rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>
                {!user
                  ? 'Sign in to Run Race'
                  : running
                    ? `Racing ${contenders} queries...`
                    : `Run ${contenders}-User Race`}
              </span>
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-[#FEF2F2] border border-[#DC2626]/30 text-[#991B1B] rounded-md px-4 py-2.5 text-xs">
            {error}
          </div>
        )}
      </section>

      {/* Live Proof Output */}
      {liveResult && (
        <section className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#ECECE8] pb-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-5 h-5 text-[#15803D]" />
              <div>
                <h2 className="font-display text-lg font-semibold text-[#111214]">
                  Invariant Passed — Seat {liveResult.seatLabel} Locked Exclusively
                </h2>
                <p className="text-xs text-[#5C5E63]">
                  {liveResult.run.isolationMethod} · Winner:{' '}
                  <span className="font-mono text-[#111214]">{liveResult.run.winnerAlias}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onInspectSeatMap(liveResult.run.eventId)}
              className="text-xs font-medium text-[#D9381E] hover:underline cursor-pointer"
            >
              View locked seat on live map
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-6">
            <div>
              <div className="text-xs text-[#6B6D72]">Contenders</div>
              <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-[#111214]">
                {liveResult.run.contenders}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#6B6D72]">Winners (200 OK)</div>
              <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-[#15803D]">
                {liveResult.run.winners}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#6B6D72]">Rejected (409)</div>
              <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-[#111214]">
                {liveResult.run.rejected}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#6B6D72]">Duplicate Winners</div>
              <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-[#15803D]">
                {liveResult.duplicateWinners}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#6B6D72]">Elapsed / P95</div>
              <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-[#111214]">
                {liveResult.run.elapsedMs}ms{' '}
                <span className="text-sm font-normal text-[#6B6D72]">
                  / {liveResult.run.p95Ms}ms
                </span>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto border-t border-[#ECECE8] pt-4">
            <div className="text-xs font-medium text-[#5C5E63] mb-2">
              Sample Contender Execution Trace (1 Winner + First 11 Rejections)
            </div>
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#ECECE8] text-[#6B6D72]">
                  <th className="py-2 pr-4 font-medium">Contender</th>
                  <th className="py-2 pr-4 font-medium">HTTP</th>
                  <th className="py-2 pr-4 font-medium">Outcome</th>
                  <th className="py-2 text-right font-medium">Query Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2F2EE] font-mono tabular-nums">
                {liveResult.sampleOutcomes.map((item) => (
                  <tr key={item.alias}>
                    <td className="py-2 pr-4 text-[#111214]">{item.alias}</td>
                    <td
                      className={`py-2 pr-4 font-semibold ${
                        item.won ? 'text-[#15803D]' : 'text-[#6B6D72]'
                      }`}
                    >
                      {item.status}
                    </td>
                    <td className="py-2 pr-4 font-sans text-[#45474B]">{item.message}</td>
                    <td className="py-2 text-right text-[#111214]">{item.latencyMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Recorded Benchmark History in PostgreSQL */}
      <section className="bg-white border border-[#E4E4E0] rounded-lg p-6 space-y-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#111214]">
            Recorded PostgreSQL Benchmark History
          </h2>
          <p className="text-xs text-[#5C5E63] mt-0.5">
            Every run is persisted in PostgreSQL to verify zero duplicate seat allocations across
            deployments.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E4E4E0] text-[#6B6D72]">
                <th className="py-2.5 pr-4 font-medium">Timestamp</th>
                <th className="py-2.5 pr-4 font-medium">Event</th>
                <th className="py-2.5 pr-4 font-medium">Seat</th>
                <th className="py-2.5 pr-4 text-right font-medium">Contenders</th>
                <th className="py-2.5 pr-4 text-right font-medium">Winners</th>
                <th className="py-2.5 pr-4 text-right font-medium">Rejected</th>
                <th className="py-2.5 pr-4 font-medium">Winning Alias</th>
                <th className="py-2.5 text-right font-medium">Total / P95</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F2F2EE]">
              {history.map((run) => (
                <tr key={run.id} className="hover:bg-[#FAFAF8]">
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-[#5C5E63]">
                    {formatShortTimestamp(run.createdAt)}
                  </td>
                  <td className="py-2.5 pr-4 font-medium text-[#111214]">
                    {run.eventTitle ?? `Event #${run.eventId}`}
                  </td>
                  <td className="py-2.5 pr-4 font-mono font-semibold text-[#111214]">
                    {run.seatLabel}
                  </td>
                  <td className="py-2.5 pr-4 text-right font-mono tabular-nums">
                    {run.contenders}
                  </td>
                  <td className="py-2.5 pr-4 text-right font-mono tabular-nums font-semibold text-[#15803D]">
                    {run.winners}
                  </td>
                  <td className="py-2.5 pr-4 text-right font-mono tabular-nums text-[#5C5E63]">
                    {run.rejected}
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-[#111214]">{run.winnerAlias}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-[#111214]">
                    {run.elapsedMs}ms / {run.p95Ms}ms
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
