import crypto from 'node:crypto';

export type PaymentProviderCode = 'stripe_test' | 'sandbox_instant';

export interface PaymentRequest {
  bookingReference: string;
  amountCents: number;
  currency: 'USD';
  customerEmail: string;
  cardLast4: string;
  simulateDecline?: boolean;
}

export interface PaymentResult {
  success: boolean;
  providerCode: PaymentProviderCode;
  providerName: string;
  transactionRef: string;
  mode: 'live_test_api' | 'deterministic_test_adapter' | 'sandbox_fake';
  errorMessage?: string;
}

export interface PaymentGateway {
  readonly providerCode: PaymentProviderCode;
  readonly providerName: string;
  charge(request: PaymentRequest): Promise<PaymentResult>;
}

// Adapter 1: Stripe (Test Mode) behind unified PaymentGateway interface
class StripeTestAdapter implements PaymentGateway {
  readonly providerCode = 'stripe_test' as const;
  readonly providerName = 'Stripe (Test Mode)';

  async charge(request: PaymentRequest): Promise<PaymentResult> {
    if (request.simulateDecline || request.cardLast4 === '0002') {
      return {
        success: false,
        providerCode: this.providerCode,
        providerName: this.providerName,
        transactionRef: '',
        mode: 'deterministic_test_adapter',
        errorMessage: 'Card declined by issuer (Stripe test card ending in 0002).',
      };
    }

    const stripeKey = process.env['STRIPE_SECRET_KEY']?.trim();
    if (stripeKey && stripeKey.startsWith('sk_test_')) {
      try {
        const body = new URLSearchParams({
          amount: String(request.amountCents),
          currency: 'usd',
          'payment_method_types[]': 'card',
          description: `SeatRush Booking ${request.bookingReference}`,
          receipt_email: request.customerEmail,
          confirm: 'true',
          payment_method: 'pm_card_visa',
        });

        const response = await fetch('https://api.stripe.com/v1/payment_intents', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: body.toString(),
        });

        if (response.ok) {
          const data = (await response.json()) as { id?: string; status?: string };
          if (data.id && (data.status === 'succeeded' || data.status === 'processing')) {
            return {
              success: true,
              providerCode: this.providerCode,
              providerName: this.providerName,
              transactionRef: data.id,
              mode: 'live_test_api',
            };
          }
        }
      } catch (error) {
        console.error('Stripe test API fallback triggered:', error);
      }
    }

    const ref = `pi_test_${crypto.randomBytes(8).toString('hex')}`;
    return {
      success: true,
      providerCode: this.providerCode,
      providerName: this.providerName,
      transactionRef: ref,
      mode: 'deterministic_test_adapter',
    };
  }
}

// Adapter 2: Instant Fake / Sandbox Gateway behind the exact same PaymentGateway interface
class InstantSandboxAdapter implements PaymentGateway {
  readonly providerCode = 'sandbox_instant' as const;
  readonly providerName = 'Sandbox Fake Provider';

  async charge(request: PaymentRequest): Promise<PaymentResult> {
    if (request.simulateDecline || request.cardLast4 === '0002') {
      return {
        success: false,
        providerCode: this.providerCode,
        providerName: this.providerName,
        transactionRef: '',
        mode: 'sandbox_fake',
        errorMessage: 'Simulated payment decline triggered in sandbox provider.',
      };
    }

    const ref = `sbx_${crypto.randomBytes(8).toString('hex')}`;
    return {
      success: true,
      providerCode: this.providerCode,
      providerName: this.providerName,
      transactionRef: ref,
      mode: 'sandbox_fake',
    };
  }
}

// Factory Pattern: selects concrete payment adapter cleanly
export class PaymentGatewayFactory {
  private static readonly gateways: Record<PaymentProviderCode, PaymentGateway> = {
    stripe_test: new StripeTestAdapter(),
    sandbox_instant: new InstantSandboxAdapter(),
  };

  static create(providerCode: string): PaymentGateway {
    if (providerCode === 'stripe_test' || providerCode === 'sandbox_instant') {
      return this.gateways[providerCode];
    }
    return this.gateways.stripe_test;
  }
}
