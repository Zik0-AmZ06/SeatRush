import crypto from 'node:crypto';

export interface TicketSeatItem {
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
  seats: TicketSeatItem[];
  pricingStrategy: string;
  totalCents: number;
  paymentProvider: string;
  paymentRef: string;
  verificationHash: string;
  issuedAtIso: string;
}

// Builder Pattern: fluently assembles immutable, verifiable ticket passes
export class TicketPassBuilder {
  private bookingReference = '';
  private eventTitle = '';
  private venue = '';
  private city = '';
  private eventDateIso = '';
  private holderEmail = '';
  private holderName = '';
  private seats: TicketSeatItem[] = [];
  private pricingStrategy = 'standard';
  private totalCents = 0;
  private paymentProvider = '';
  private paymentRef = '';

  forBooking(reference: string): this {
    this.bookingReference = reference;
    return this;
  }

  forEvent(params: {
    title: string;
    venue: string;
    city: string;
    eventDate: Date;
  }): this {
    this.eventTitle = params.title;
    this.venue = params.venue;
    this.city = params.city;
    this.eventDateIso = params.eventDate.toISOString();
    return this;
  }

  forHolder(email: string, name?: string | null): this {
    this.holderEmail = email;
    this.holderName = name?.trim() || email.split('@')[0];
    return this;
  }

  withSeats(seats: TicketSeatItem[]): this {
    this.seats = [...seats].sort((a, b) =>
      a.rowLabel === b.rowLabel
        ? a.seatNumber - b.seatNumber
        : a.rowLabel.localeCompare(b.rowLabel),
    );
    return this;
  }

  withPayment(params: {
    pricingStrategy: string;
    totalCents: number;
    provider: string;
    paymentRef: string;
  }): this {
    this.pricingStrategy = params.pricingStrategy;
    this.totalCents = params.totalCents;
    this.paymentProvider = params.provider;
    this.paymentRef = params.paymentRef;
    return this;
  }

  build(): TicketPass {
    if (!this.bookingReference || !this.eventTitle || this.seats.length === 0) {
      throw new Error('TicketPassBuilder requires booking reference, event, and seats.');
    }

    const primarySection = this.seats[0].section;
    const gate =
      primarySection === 'VIP Front'
        ? 'Gate A · Priority Acoustic Foyer'
        : primarySection === 'Orchestra'
          ? 'Gate B · Main Floor Concourse'
          : 'Gate C · Upper Mezzanine Stair';

    const issuedAtIso = new Date().toISOString();
    const digest = crypto
      .createHash('sha256')
      .update(
        `${this.bookingReference}:${this.holderEmail}:${this.seats.map((s) => s.label).join(',')}:${this.paymentRef}`,
      )
      .digest('hex')
      .slice(0, 16)
      .toUpperCase();

    return {
      ticketId: `TKT-${digest.slice(0, 8)}`,
      bookingReference: this.bookingReference,
      eventTitle: this.eventTitle,
      venue: this.venue,
      city: this.city,
      eventDateIso: this.eventDateIso,
      doorsOpenNote: 'Doors open 60 minutes prior to performance',
      gate,
      holderEmail: this.holderEmail,
      holderName: this.holderName,
      seats: this.seats,
      pricingStrategy: this.pricingStrategy,
      totalCents: this.totalCents,
      paymentProvider: this.paymentProvider,
      paymentRef: this.paymentRef,
      verificationHash: digest,
      issuedAtIso,
    };
  }
}
