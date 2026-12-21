import { MockSanctionsProvider, type SanctionsProvider } from 'sanctions-oracle';
import type { DenylistClient } from './app';

export interface PaymentScreeningServiceOptions {
  /** Sanctions source to consult. Defaults to the bundled MockSanctionsProvider. */
  sanctionsProvider?: SanctionsProvider;
  /** Reads the on-chain denylist (e.g. the denylist-gate contract). */
  denylistReader: DenylistClient;
}

export interface ScreenRequest {
  source: string;
  destination: string;
}

export interface ScreenOutcome {
  allowed: boolean;
  /** Every reason the payment was blocked; empty when allowed. */
  reasons: string[];
}

export interface PaymentScreeningService {
  screen(request: ScreenRequest): Promise<ScreenOutcome>;
}

/**
 * Pre-submission payment screening: both parties are checked against the
 * sanctions provider and the on-chain denylist, and *all* failing checks are
 * reported (unlike {@link screenPayment}, which stops at the first).
 */
export function createPaymentScreeningService(
  options: PaymentScreeningServiceOptions,
): PaymentScreeningService {
  const provider = options.sanctionsProvider ?? new MockSanctionsProvider();
  const denylist = options.denylistReader;

  return {
    async screen({ source, destination }: ScreenRequest): Promise<ScreenOutcome> {
      const reasons: string[] = [];
      const parties = [
        { party: 'source', address: source },
        { party: 'destination', address: destination },
      ];
      for (const { party, address } of parties) {
        const [sanctions, denied] = await Promise.all([
          provider.checkAddress(address),
          denylist.isDenylisted(address),
        ]);
        if (sanctions.flagged) {
          reasons.push(`${party} address is on a sanctions watchlist (${sanctions.source})`);
        }
        if (denied) {
          reasons.push(`${party} address is on the on-chain denylist`);
        }
      }
      return { allowed: reasons.length === 0, reasons };
    },
  };
}
