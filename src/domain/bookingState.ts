export type BookingState = 'HELD' | 'PAID' | 'CANCELLED' | 'EXPIRED';

export class IllegalStateTransitionError extends Error {
  public readonly statusCode = 409;
  public readonly from: BookingState;
  public readonly to: BookingState;

  constructor(from: BookingState, to: BookingState, reason?: string) {
    super(
      reason ??
        `Illegal booking state transition from ${from} to ${to}. Allowed transitions from ${from}: ${ALLOWED_TRANSITIONS[from].join(', ') || 'none (terminal state)'}.`,
    );
    this.name = 'IllegalStateTransitionError';
    this.from = from;
    this.to = to;
  }
}

const ALLOWED_TRANSITIONS: Record<BookingState, readonly BookingState[]> = {
  HELD: ['PAID', 'CANCELLED', 'EXPIRED'],
  PAID: [],
  CANCELLED: [],
  EXPIRED: [],
};

export interface BookingStateHandler {
  readonly state: BookingState;
  canTransitionTo(target: BookingState): boolean;
  transitionTo(target: BookingState): BookingState;
}

class ConcreteBookingState implements BookingStateHandler {
  constructor(public readonly state: BookingState) {}

  canTransitionTo(target: BookingState): boolean {
    return ALLOWED_TRANSITIONS[this.state].includes(target);
  }

  transitionTo(target: BookingState): BookingState {
    if (!this.canTransitionTo(target)) {
      throw new IllegalStateTransitionError(this.state, target);
    }
    return target;
  }
}

export class BookingStateMachine {
  private static readonly handlers: Record<BookingState, BookingStateHandler> = {
    HELD: new ConcreteBookingState('HELD'),
    PAID: new ConcreteBookingState('PAID'),
    CANCELLED: new ConcreteBookingState('CANCELLED'),
    EXPIRED: new ConcreteBookingState('EXPIRED'),
  };

  static getHandler(state: string): BookingStateHandler {
    if (state === 'HELD' || state === 'PAID' || state === 'CANCELLED' || state === 'EXPIRED') {
      return this.handlers[state];
    }
    throw new Error(`Unknown booking state: ${state}`);
  }

  static transition(currentState: string, nextState: BookingState): BookingState {
    return this.getHandler(currentState).transitionTo(nextState);
  }

  static allowedNextStates(currentState: string): readonly BookingState[] {
    const handler = this.getHandler(currentState);
    return ALLOWED_TRANSITIONS[handler.state];
  }
}
