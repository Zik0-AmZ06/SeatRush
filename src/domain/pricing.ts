export type PricingStrategyCode = 'standard' | 'early_bird' | 'vip_surge' | 'demand';

export interface PricingContext {
  eventId: number;
  basePriceCents: number;
  section: string;
  tierMultiplier: number; // percentage e.g. 160 = 1.6x
  occupancyRatio: number; // 0.0 to 1.0
  strategyCode: PricingStrategyCode;
}

export interface PriceQuote {
  unitPriceCents: number;
  baseTierCents: number;
  adjustmentCents: number;
  adjustmentLabel: string;
  strategyCode: PricingStrategyCode;
  strategyName: string;
}

export interface PricingStrategy {
  readonly code: PricingStrategyCode;
  readonly name: string;
  readonly description: string;
  calculate(ctx: PricingContext): PriceQuote;
}

class StandardPricingStrategy implements PricingStrategy {
  readonly code = 'standard' as const;
  readonly name = 'Standard Face Value';
  readonly description = 'Base ticket face value scaled only by venue section tier.';

  calculate(ctx: PricingContext): PriceQuote {
    const baseTierCents = Math.round((ctx.basePriceCents * ctx.tierMultiplier) / 100);
    return {
      unitPriceCents: baseTierCents,
      baseTierCents,
      adjustmentCents: 0,
      adjustmentLabel: 'Face value',
      strategyCode: this.code,
      strategyName: this.name,
    };
  }
}

class EarlyBirdPricingStrategy implements PricingStrategy {
  readonly code = 'early_bird' as const;
  readonly name = 'Early Bird (-20%)';
  readonly description = '20% advance-purchase discount applied across all venue tiers.';

  calculate(ctx: PricingContext): PriceQuote {
    const baseTierCents = Math.round((ctx.basePriceCents * ctx.tierMultiplier) / 100);
    const discount = -Math.round(baseTierCents * 0.2);
    return {
      unitPriceCents: Math.max(1000, baseTierCents + discount),
      baseTierCents,
      adjustmentCents: discount,
      adjustmentLabel: '20% early-bird savings',
      strategyCode: this.code,
      strategyName: this.name,
    };
  }
}

class VipSurgePricingStrategy implements PricingStrategy {
  readonly code = 'vip_surge' as const;
  readonly name = 'VIP Priority (+35% Front)';
  readonly description = 'Adds +35% hospitality premium to VIP Front and +15% to Orchestra.';

  calculate(ctx: PricingContext): PriceQuote {
    const baseTierCents = Math.round((ctx.basePriceCents * ctx.tierMultiplier) / 100);
    const rate =
      ctx.section === 'VIP Front' ? 0.35 : ctx.section === 'Orchestra' ? 0.15 : 0;
    const adjustmentCents = Math.round(baseTierCents * rate);
    return {
      unitPriceCents: baseTierCents + adjustmentCents,
      baseTierCents,
      adjustmentCents,
      adjustmentLabel:
        rate > 0 ? `+${Math.round(rate * 100)}% priority lounge` : 'Standard balcony',
      strategyCode: this.code,
      strategyName: this.name,
    };
  }
}

class DemandBasedPricingStrategy implements PricingStrategy {
  readonly code = 'demand' as const;
  readonly name = 'Demand-Based Dynamic';
  readonly description = 'Adjusts pricing automatically as sell-through crosses 40% and 70%.';

  calculate(ctx: PricingContext): PriceQuote {
    const baseTierCents = Math.round((ctx.basePriceCents * ctx.tierMultiplier) / 100);
    let rate = 0;
    let label = 'Normal demand';
    if (ctx.occupancyRatio >= 0.7) {
      rate = 0.3;
      label = '+30% high demand (>70% sold)';
    } else if (ctx.occupancyRatio >= 0.4) {
      rate = 0.15;
      label = '+15% rising demand (>40% sold)';
    }
    const adjustmentCents = Math.round(baseTierCents * rate);
    return {
      unitPriceCents: baseTierCents + adjustmentCents,
      baseTierCents,
      adjustmentCents,
      adjustmentLabel: label,
      strategyCode: this.code,
      strategyName: this.name,
    };
  }
}

export const PRICING_STRATEGIES: Record<PricingStrategyCode, PricingStrategy> = {
  standard: new StandardPricingStrategy(),
  early_bird: new EarlyBirdPricingStrategy(),
  vip_surge: new VipSurgePricingStrategy(),
  demand: new DemandBasedPricingStrategy(),
};

export interface IPricingService {
  quoteSeat(ctx: PricingContext): PriceQuote;
  invalidateEvent(eventId: number): void;
}

class CorePricingService implements IPricingService {
  quoteSeat(ctx: PricingContext): PriceQuote {
    const strategy = PRICING_STRATEGIES[ctx.strategyCode] ?? PRICING_STRATEGIES.standard;
    return strategy.calculate(ctx);
  }

  invalidateEvent(_eventId: number): void {
    // No-op in base service
  }
}

// Decorator 1: Short-TTL Caching Decorator around PricingService
class CachingPricingDecorator implements IPricingService {
  private readonly cache = new Map<string, { quote: PriceQuote; expiresAt: number }>();
  private readonly ttlMs = 15_000;
  public hits = 0;
  public misses = 0;

  constructor(private readonly inner: IPricingService) {}

  quoteSeat(ctx: PricingContext): PriceQuote {
    const occupancyBucket = Math.floor(ctx.occupancyRatio * 20);
    const key = `${ctx.eventId}:${ctx.strategyCode}:${ctx.section}:${ctx.tierMultiplier}:${occupancyBucket}`;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      this.hits++;
      return cached.quote;
    }
    this.misses++;
    const quote = this.inner.quoteSeat(ctx);
    this.cache.set(key, { quote, expiresAt: now + this.ttlMs });
    return quote;
  }

  invalidateEvent(eventId: number): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${eventId}:`)) {
        this.cache.delete(key);
      }
    }
    this.inner.invalidateEvent(eventId);
  }
}

// Decorator 2: Metrics Decorator around PricingService
class MetricsPricingDecorator implements IPricingService {
  public totalQuotes = 0;
  public totalDurationUs = 0;

  constructor(
    private readonly inner: IPricingService,
    private readonly cacheLayer: CachingPricingDecorator,
  ) {}

  quoteSeat(ctx: PricingContext): PriceQuote {
    const start = performance.now();
    const quote = this.inner.quoteSeat(ctx);
    const elapsedUs = Math.round((performance.now() - start) * 1000);
    this.totalQuotes++;
    this.totalDurationUs += elapsedUs;
    return quote;
  }

  invalidateEvent(eventId: number): void {
    this.inner.invalidateEvent(eventId);
  }

  getMetrics() {
    const totalLookups = this.cacheLayer.hits + this.cacheLayer.misses;
    return {
      totalQuotes: this.totalQuotes,
      cacheHits: this.cacheLayer.hits,
      cacheMisses: this.cacheLayer.misses,
      cacheHitRate: totalLookups > 0 ? Math.round((this.cacheLayer.hits / totalLookups) * 100) : 0,
      avgDurationUs:
        this.totalQuotes > 0 ? Math.round(this.totalDurationUs / this.totalQuotes) : 0,
    };
  }
}

const coreService = new CorePricingService();
const cachingService = new CachingPricingDecorator(coreService);
export const pricingService = new MetricsPricingDecorator(cachingService, cachingService);
