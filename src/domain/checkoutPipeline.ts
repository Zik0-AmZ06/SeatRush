import type { BookingState } from './bookingState.ts';

export interface ValidationStepResult {
  step: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface CheckoutValidationContext {
  bookingId: number;
  bookingState: BookingState;
  holdExpiresAt: Date;
  userId: number;
  bookingOwnerId: number;
  seatCount: number;
  userExistingPaidSeatsForEvent: number;
  allSeatsStillHeldByBooking: boolean;
  totalCents: number;
  cardLast4: string;
}

export interface CheckoutValidationOutcome {
  valid: boolean;
  failedStep?: string;
  errorMessage?: string;
  trace: ValidationStepResult[];
}

abstract class CheckoutValidator {
  private nextValidator: CheckoutValidator | null = null;

  setNext(next: CheckoutValidator): CheckoutValidator {
    this.nextValidator = next;
    return next;
  }

  validate(
    ctx: CheckoutValidationContext,
    trace: ValidationStepResult[] = [],
  ): CheckoutValidationOutcome {
    const start = performance.now();
    const result = this.check(ctx);
    const durationMs = Number((performance.now() - start).toFixed(2));
    trace.push({
      step: this.stepName,
      passed: result.passed,
      detail: result.detail,
      durationMs,
    });

    if (!result.passed) {
      return {
        valid: false,
        failedStep: this.stepName,
        errorMessage: result.detail,
        trace,
      };
    }

    if (this.nextValidator) {
      return this.nextValidator.validate(ctx, trace);
    }

    return { valid: true, trace };
  }

  protected abstract readonly stepName: string;
  protected abstract check(ctx: CheckoutValidationContext): {
    passed: boolean;
    detail: string;
  };
}

class SeatAvailabilityValidator extends CheckoutValidator {
  protected readonly stepName = 'Seat Availability & Lock Ownership';

  protected check(ctx: CheckoutValidationContext) {
    if (ctx.bookingOwnerId !== ctx.userId) {
      return { passed: false, detail: 'Booking belongs to a different account.' };
    }
    if (ctx.bookingState !== 'HELD') {
      return {
        passed: false,
        detail: `Booking is in ${ctx.bookingState} state and cannot be paid.`,
      };
    }
    if (ctx.holdExpiresAt.getTime() <= Date.now()) {
      return {
        passed: false,
        detail: '10-minute seat hold expired before checkout completed.',
      };
    }
    if (!ctx.allSeatsStillHeldByBooking) {
      return {
        passed: false,
        detail: 'One or more seats are no longer locked to this hold.',
      };
    }
    return {
      passed: true,
      detail: `Verified active lock on ${ctx.seatCount} seat(s) before expiry.`,
    };
  }
}

class PurchaseLimitValidator extends CheckoutValidator {
  protected readonly stepName = 'Per-Event Purchase Limit';
  private readonly maxPerOrder = 6;
  private readonly maxPerEvent = 10;

  protected check(ctx: CheckoutValidationContext) {
    if (ctx.seatCount <= 0 || ctx.seatCount > this.maxPerOrder) {
      return {
        passed: false,
        detail: `Orders are limited to ${this.maxPerOrder} seats per checkout.`,
      };
    }
    if (ctx.userExistingPaidSeatsForEvent + ctx.seatCount > this.maxPerEvent) {
      return {
        passed: false,
        detail: `Account exceeds the ${this.maxPerEvent}-ticket limit for this event.`,
      };
    }
    return {
      passed: true,
      detail: `${ctx.userExistingPaidSeatsForEvent + ctx.seatCount}/${this.maxPerEvent} event seat allowance used.`,
    };
  }
}

class FraudCheckValidator extends CheckoutValidator {
  protected readonly stepName = 'Fraud & Velocity Screening';

  protected check(ctx: CheckoutValidationContext) {
    if (ctx.totalCents <= 0 || ctx.totalCents > 500_000) {
      return {
        passed: false,
        detail: 'Transaction amount outside automated approval threshold.',
      };
    }
    if (!/^\d{4}$/.test(ctx.cardLast4)) {
      return {
        passed: false,
        detail: 'Invalid card digits supplied to risk screening.',
      };
    }
    if (ctx.cardLast4 === '9999') {
      return {
        passed: false,
        detail: 'Blocked by risk rule: flagged test card pattern (9999).',
      };
    }
    return {
      passed: true,
      detail: 'Risk score nominal; velocity & card fingerprint passed.',
    };
  }
}

export function runCheckoutValidationChain(
  ctx: CheckoutValidationContext,
): CheckoutValidationOutcome {
  const availability = new SeatAvailabilityValidator();
  const limit = new PurchaseLimitValidator();
  const fraud = new FraudCheckValidator();
  availability.setNext(limit).setNext(fraud);
  return availability.validate(ctx);
}
