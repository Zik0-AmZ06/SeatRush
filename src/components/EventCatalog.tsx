import { useState } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import type { EventSummary } from '../types.ts';
import { formatCurrency, formatEventDate, formatEventTime } from '../lib/format.ts';

interface EventCatalogProps {
  events: EventSummary[];
  loading: boolean;
  error: string | null;
  onSelectEvent: (eventId: number) => void;
  onOpenConcurrencyLab: () => void;
}

const CATEGORIES = ['All', 'Symphony', 'Electronic', 'Jazz', 'Summit'];

export function EventCatalog({
  events,
  loading,
  error,
  onSelectEvent,
  onOpenConcurrencyLab,
}: EventCatalogProps) {
  const [category, setCategory] = useState('All');
  const [query, setQuery] = useState('');

  if (loading) {
    return (
      <div className="max-w-[1280px] mx-auto px-6 py-12 space-y-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div className="lg:col-span-5 h-72 bg-[#EBEBE6] rounded-lg animate-pulse" />
          <div className="lg:col-span-7 h-72 bg-[#EBEBE6] rounded-lg animate-pulse" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-80 bg-[#EBEBE6] rounded-lg animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-[1280px] mx-auto px-6 py-16">
        <div className="border border-[#E4E4E0] bg-white rounded-lg p-8 max-w-xl">
          <h2 className="font-display text-xl font-semibold text-[#111214]">
            Unable to load events
          </h2>
          <p className="mt-2 text-sm text-[#5C5E63]">{error}</p>
        </div>
      </div>
    );
  }

  const featured = events[0];
  const filtered = events.filter((ev) => {
    const matchesCategory = category === 'All' || ev.category === category;
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      ev.title.toLowerCase().includes(q) ||
      ev.venue.toLowerCase().includes(q) ||
      ev.city.toLowerCase().includes(q) ||
      ev.category.toLowerCase().includes(q);
    return matchesCategory && matchesQuery;
  });

  return (
    <div className="max-w-[1280px] mx-auto px-6 py-10 space-y-14">
      {featured && (
        <section aria-label="Featured live performance">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-5 flex flex-col justify-between bg-white border border-[#E4E4E0] rounded-lg p-8">
              <div>
                <p className="text-xs font-medium text-[#5C5E63] flex flex-wrap items-center gap-2">
                  <span>{featured.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {featured.venue}, {featured.city}
                  </span>
                </p>

                <h1
                  className="mt-4 font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#111214] leading-[1.12]"
                  style={{ textWrap: 'balance' }}
                >
                  {featured.title}
                </h1>

                <p className="mt-4 text-[15px] leading-relaxed text-[#45474B]">
                  {featured.subtitle}
                </p>

                <div className="mt-6 pt-5 border-t border-[#ECECE8] grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <div className="text-xs text-[#6B6D72]">Performance</div>
                    <div className="mt-1 font-medium text-[#111214]">
                      {formatEventDate(featured.eventDate)} · {formatEventTime(featured.eventDate)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#6B6D72]">Live Inventory</div>
                    <div className="mt-1 font-mono tabular-nums font-medium text-[#111214]">
                      {featured.availableCount} of {featured.totalSeats} open
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#6B6D72]">From</div>
                    <div className="mt-1 font-mono tabular-nums font-semibold text-[#111214]">
                      {formatCurrency(featured.startingPriceCents ?? featured.basePriceCents)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#6B6D72]">Pricing Rule</div>
                    <div className="mt-1 font-medium text-[#111214]">
                      {featured.pricingStrategyName}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => onSelectEvent(featured.id)}
                  className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-[#D9381E] hover:bg-[#BC2E17] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D9381E]"
                >
                  <span>Select Seats on Live Map</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onOpenConcurrencyLab}
                  className="text-sm font-medium text-[#45474B] hover:text-[#111214] underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Run 500-user seat race
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 relative rounded-lg overflow-hidden bg-[#18191C] min-h-[340px]">
              <img
                src={featured.imageUrl}
                alt={`${featured.title} at ${featured.venue}`}
                referrerPolicy="no-referrer"
                className="w-full h-full lg:h-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent p-6 flex items-end justify-between gap-4">
                <div className="text-white">
                  <div className="text-xs text-white/80">
                    Atomic 10-minute seat holds · Real-time WebSocket locking
                  </div>
                  <div className="mt-1 font-display text-lg font-semibold">
                    {featured.venue} — {featured.totalSeats} tiered seats
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums text-xs text-white/90 shrink-0">
                  {featured.occupancyPercent}% sold
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      <section aria-label="Upcoming live events" className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#E4E4E0] pb-5">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-[#111214]">
              Season Schedule
            </h2>
            <p className="mt-1 text-sm text-[#5C5E63]">
              Pick any event to inspect live seat availability and lock seats for 10 minutes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="tablist"
              aria-label="Event categories"
              className="flex items-center gap-1 p-1 bg-[#EBEBE6] rounded-md"
            >
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={category === cat}
                  onClick={() => setCategory(cat)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    category === cat
                      ? 'bg-white text-[#111214] shadow-xs'
                      : 'text-[#5C5E63] hover:text-[#111214]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <label className="relative flex items-center">
              <Search className="w-4 h-4 text-[#6B6D72] absolute left-3 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search venue or city"
                className="pl-9 pr-3 py-2 text-xs bg-white border border-[#D4D4CE] rounded-md text-[#111214] placeholder:text-[#86888D] focus:outline-none focus:border-[#111214] w-48"
              />
            </label>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="bg-white border border-[#E4E4E0] rounded-lg p-12 text-center">
            <p className="text-sm font-medium text-[#111214]">No matching events found.</p>
            <button
              type="button"
              onClick={() => {
                setCategory('All');
                setQuery('');
              }}
              className="mt-3 text-xs font-medium text-[#D9381E] hover:underline cursor-pointer"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
            {filtered.map((ev) => (
              <article
                key={ev.id}
                onClick={() => onSelectEvent(ev.id)}
                className="group bg-white border border-[#E4E4E0] rounded-lg overflow-hidden flex flex-col cursor-pointer transition-transform duration-150 hover:-translate-y-0.5"
              >
                <div className="aspect-[4/3] bg-[#18191C] overflow-hidden relative">
                  <img
                    src={ev.imageUrl}
                    alt={`${ev.title} venue`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </div>

                <div className="p-5 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="text-xs text-[#6B6D72] flex items-center gap-2">
                      <span>{ev.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ev.city}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatEventDate(ev.eventDate)}</span>
                    </div>

                    <h3 className="mt-2 font-display text-lg font-semibold text-[#111214] group-hover:text-[#D9381E] transition-colors">
                      {ev.title}
                    </h3>

                    <p className="mt-1.5 text-sm text-[#5C5E63] line-clamp-2">
                      {ev.venue} — {ev.subtitle}
                    </p>
                  </div>

                  <div className="mt-5 pt-4 border-t border-[#ECECE8] flex items-end justify-between gap-4">
                    <div>
                      <div className="text-xs text-[#6B6D72]">
                        {ev.pricingStrategyName}
                      </div>
                      <div className="mt-0.5 font-mono tabular-nums text-base font-semibold text-[#111214]">
                        From {formatCurrency(ev.startingPriceCents ?? ev.basePriceCents)}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="font-mono tabular-nums text-xs text-[#45474B]">
                        {ev.availableCount} seats open
                      </div>
                      <div className="mt-1 text-xs font-medium text-[#D9381E] inline-flex items-center gap-1">
                        <span>Seat map</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
