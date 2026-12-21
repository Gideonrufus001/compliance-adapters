/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { Keypair, Networks, StrKey, WebAuth } from '@stellar/stellar-sdk';
import { type Logger, noopLogger } from '@compliance-adapters/logger';
import { isValidStellarAddress } from '@compliance-adapters/shared';

/**
 * Thrown by {@link generateChallenge} when the client account is neither a
 * valid `G...` account nor a valid muxed `M...` account.
 *
 * @example
 * ```ts
 * import { InvalidClientAddressError } from '@compliance-adapters/sep10-auth';
 *
 * try {
 *   generateChallenge('not-an-address', serverKeypair);
 * } catch (err) {
 *   if (err instanceof InvalidClientAddressError) {
 *     // respond with HTTP 400
 *   }
 * }
 * ```
 */
export class InvalidClientAddressError extends Error {
  constructor(address: string) {
    super(`Invalid client address: ${address}`);
    this.name = 'InvalidClientAddressError';
  }
}

/**
 * Thrown by {@link generateChallenge} when `memo` is not a numeric string
 * representing a 64-bit unsigned integer.
 *
 * @example
 * ```ts
 * import { InvalidMemoError } from '@compliance-adapters/sep10-auth';
 *
 * try {
 *   generateChallenge(clientAddress, serverKeypair, { memo: 'abc' });
 * } catch (err) {
 *   if (err instanceof InvalidMemoError) {
 *     // respond with HTTP 400
 *   }
 * }
 * ```
 */
export class InvalidMemoError extends Error {
  constructor(memo: string) {
    super(`Invalid memo: "${memo}" must be a numeric string representing a 64-bit unsigned integer`);
    this.name = 'InvalidMemoError';
  }
}

/**
 * Thrown by {@link generateChallenge} when a `memo` is supplied together with a
 * muxed (`M...`) client account.
 *
 * @example
 * ```ts
 * import { MemoWithMuxedAccountError } from '@compliance-adapters/sep10-auth';
 *
 * try {
 *   generateChallenge('M...', serverKeypair, { memo: '123' });
 * } catch (err) {
 *   if (err instanceof MemoWithMuxedAccountError) {
 *     // drop the memo; the mux id already identifies the sub-user
 *   }
 * }
 * ```
 */
export class MemoWithMuxedAccountError extends Error {
  constructor() {
    super(
      'sep10-auth: a memo cannot be combined with a muxed (M...) client account; SEP-10 identifies the sub-user by the mux id instead',
    );
    this.name = 'MemoWithMuxedAccountError';
  }
}

/**
 * Thrown by {@link generateChallenge} when `timeoutSec` is not a finite number
 * in the range `(0, MAX_TIMEOUT_SECONDS]`.
 *
 * @example
 * ```ts
 * import { InvalidTimeoutError } from '@compliance-adapters/sep10-auth';
 *
 * try {
 *   generateChallenge(clientAddress, serverKeypair, { timeoutSec: 0 });
 * } catch (err) {
 *   if (err instanceof InvalidTimeoutError) {
 *     // respond with HTTP 400
 *   }
 * }
 * ```
 */
export class InvalidTimeoutError extends Error {
  constructor(value: number) {
    super(
      `sep10-auth: timeoutSec must be a finite integer greater than 0 and at most ${MAX_TIMEOUT_SECONDS}, got ${value}`,
    );
    this.name = 'InvalidTimeoutError';
  }
}

/**
 * Thrown by {@link assertBareDomain} (and therefore {@link generateChallenge})
 * when a domain value contains a scheme, path, or whitespace.
 *
 * @example
 * ```ts
 * import { InvalidDomainError, assertBareDomain } from '@compliance-adapters/sep10-auth';
 *
 * try {
 *   assertBareDomain('homeDomain', 'https://example.com/auth');
 * } catch (err) {
 *   if (err instanceof InvalidDomainError) {
 *     // use "example.com" instead
 *   }
 * }
 * ```
 */
export class InvalidDomainError extends Error {
  constructor(name: string, value: string) {
    super(
      `sep10-auth: ${name} must be a bare domain (no scheme, path, or whitespace), got "${value}"`,
    );
    this.name = 'InvalidDomainError';
  }
}

/**
 * Thrown by {@link resolveHomeDomain} when the requested `home_domain` is not
 * among the configured domains.
 *
 * @example
 * ```ts
 * import { UnknownHomeDomainError, resolveHomeDomain } from '@compliance-adapters/sep10-auth';
 *
 * try {
 *   resolveHomeDomain('evil.example', ['auth.example.com']);
 * } catch (err) {
 *   if (err instanceof UnknownHomeDomainError) {
 *     // respond with HTTP 400
 *   }
 * }
 * ```
 */
export class UnknownHomeDomainError extends Error {
  constructor(requested: string, configured: string[]) {
    super(
      `sep10-auth: unknown home_domain "${requested}"; must be one of: ${configured.join(', ')}`,
    );
    this.name = 'UnknownHomeDomainError';
  }
}

/**
 * Thrown by {@link generateChallenge} when the supplied server keypair has no
 * secret key and therefore cannot sign the challenge transaction.
 *
 * @example
 * ```ts
 * import { Keypair } from '@stellar/stellar-sdk';
 * import { ServerKeypairCannotSignError, generateChallenge } from '@compliance-adapters/sep10-auth';
 *
 * const publicOnly = Keypair.fromPublicKey(serverPublicKey);
 * try {
 *   generateChallenge(clientAddress, publicOnly);
 * } catch (err) {
 *   if (err instanceof ServerKeypairCannotSignError) {
 *     // configure a keypair created with Keypair.fromSecret(...)
 *   }
 * }
 * ```
 */
export class ServerKeypairCannotSignError extends Error {
  constructor() {
    super(
      'sep10-auth: serverKeypair cannot sign — provide a keypair with a secret key, not a public-key-only keypair',
    );
    this.name = 'ServerKeypairCannotSignError';
  }
}

const MAX_UINT64 = 2n ** 64n - 1n;

/** Upper bound (seconds) enforced on the challenge validity window. */
export const MAX_TIMEOUT_SECONDS = 3600;

/**
 * Throws {@link InvalidDomainError} when `value` is not a bare domain, i.e. it
 * contains a URL scheme (`://`), a `/`, or whitespace, as SEP-10 requires for
 * `home_domain` and `web_auth_domain`.
 *
 * @example
 * ```ts
 * import { assertBareDomain } from '@compliance-adapters/sep10-auth';
 *
 * assertBareDomain('homeDomain', 'auth.example.com'); // ok
 * assertBareDomain('homeDomain', 'https://auth.example.com'); // throws InvalidDomainError
 * ```
 */
export function assertBareDomain(name: string, value: string): void {
  // Bare hostname with an optional numeric port. Rejects schemes, paths, whitespace,
  // userinfo, query/fragment chars, and other malformed values.
  const isBareDomain =
    /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?))*(?::\d{1,5})?$/.test(
      value,
    );
  if (!isBareDomain) {
    throw new InvalidDomainError(name, value);
  }
}

/**
 * Resolves the SEP-10 `home_domain` request parameter against the configured
 * home domains. A missing or empty `requested` value falls back to the first
 * configured domain; any other value must exactly match a configured domain.
 *
 * @throws {@link UnknownHomeDomainError} when `requested` is not configured —
 *   callers should respond with HTTP 400, as SEP-10 recommends.
 *
 * @example
 * ```ts
 * import { resolveHomeDomain } from '@compliance-adapters/sep10-auth';
 *
 * const configured = ['auth.example.com', 'auth.example.org'];
 * resolveHomeDomain(undefined, configured); // 'auth.example.com'
 * resolveHomeDomain('auth.example.org', configured); // 'auth.example.org'
 * resolveHomeDomain('evil.example', configured); // throws UnknownHomeDomainError
 * ```
 */
export function resolveHomeDomain(
  requested: string | null | undefined,
  configured: string | string[],
): string {
  const domains = Array.isArray(configured) ? configured : [configured];
  if (domains.length === 0) {
    throw new Error('sep10-auth: configured home domains must not be empty');
  }
  if (requested === undefined || requested === null || requested === '') {
    return domains[0];
  }
  if (!domains.includes(requested)) {
    throw new UnknownHomeDomainError(requested, domains);
  }
  return requested;
}

export interface GenerateChallengeOptions {
  homeDomain?: string;
  webAuthDomain?: string;
  networkPassphrase?: string;
  /**
   * Challenge validity window in seconds. Must be finite, greater than 0 and at
   * most {@link MAX_TIMEOUT_SECONDS} (3600); otherwise {@link InvalidTimeoutError}
   * is thrown. Defaults to 900.
   */
  timeoutSec?: number;
  /** @deprecated Alias of {@link GenerateChallengeOptions.timeoutSec}; `timeoutSec` wins when both are set. */
  timeoutSeconds?: number;
  memo?: string | null;
  /**
   * The wallet's client domain, as supplied in the SEP-10 `client_domain`
   * request parameter. When set, the challenge transaction includes an
   * additional `client_domain` ManageData operation (sourced from
   * {@link GenerateChallengeOptions.clientSigningKey}) that the wallet's
   * client-domain server must co-sign alongside the client's own key.
   * Requires {@link GenerateChallengeOptions.clientSigningKey} to also be set.
   */
  clientDomain?: string;
  /**
   * The `SIGNING_KEY` published on `<clientDomain>/.well-known/stellar.toml`.
   * The caller is responsible for resolving this value; this package does not
   * fetch stellar.toml itself. Required when {@link GenerateChallengeOptions.clientDomain} is set.
   */
  clientSigningKey?: string;
  logger?: Logger;
}

/**
 * The result of {@link generateChallenge}.
 */
export interface GeneratedChallenge {
  /** Base64-encoded XDR of the unsigned (server-signed only) challenge transaction, to be sent to the client for signing. */
  transactionXDR: string;
  /** The network passphrase the challenge transaction was built for. Must be passed back into {@link verifyChallenge} unchanged. */
  networkPassphrase: string;
  /** When the challenge stops being valid, derived from `timeoutSec`. A signed challenge submitted after this time will fail verification. */
  expiresAt: Date;
}

const DEFAULT_HOME_DOMAIN = 'localhost:3000';
const DEFAULT_TIMEOUT_SECONDS = 900;

let warnedDefaultNetworkPassphrase = false;

export function warnIfDefaultNetworkPassphrase(
  networkPassphrase: string | undefined,
  context: string,
  logger?: Pick<Logger, 'warn'>,
): void {
  if (networkPassphrase != null || warnedDefaultNetworkPassphrase) return;
  if (process.env.NODE_ENV !== 'production') return;
  warnedDefaultNetworkPassphrase = true;
  const target = logger ?? console;
  target.warn(
    `sep10-auth: ${context} is using the default network passphrase (Networks.TESTNET). ` +
      'Set networkPassphrase explicitly for non-testnet deployments.',
    { networkPassphrase: Networks.TESTNET },
  );
}

/** Accepts a `G...` account or a muxed `M...` account as the SEP-10 client account. */
function isValidClientAddress(address: string): boolean {
  return isValidStellarAddress(address) || StrKey.isValidMed25519PublicKey(address);
}

/**
 * Builds a SEP-10 challenge. `clientAddress` may be a `G...` account or a muxed
 * `M...` account (SEP-10 v3); a muxed account cannot be combined with `memo`
 * ({@link MemoWithMuxedAccountError}).
 *
 * @example
 * ```ts
 * import { Keypair, Networks } from '@stellar/stellar-sdk';
 * import { generateChallenge } from '@compliance-adapters/sep10-auth';
 *
 * const serverKeypair = Keypair.fromSecret(process.env.SEP10_SERVER_SECRET!);
 * const { transactionXDR, networkPassphrase, expiresAt } = generateChallenge(
 *   'GCLIENT...',
 *   serverKeypair,
 *   {
 *     homeDomain: 'auth.example.com',
 *     webAuthDomain: 'auth.example.com',
 *     networkPassphrase: Networks.PUBLIC,
 *     timeoutSec: 300,
 *   },
 * );
 *
 * // Send transactionXDR to the client for signing.
 * ```
 */
// Takes the server's Keypair (not just its public address) because building
// and signing the SEP-10 challenge transaction requires the server's secret key.
export function generateChallenge(
  clientAddress: string,
  serverKeypair: Keypair,
  options: GenerateChallengeOptions = {},
): GeneratedChallenge {
  if (!serverKeypair.canSign()) {
    throw new ServerKeypairCannotSignError();
  }

  if (!isValidClientAddress(clientAddress)) {
    throw new InvalidClientAddressError(clientAddress);
  }

  const logger = options.logger ?? noopLogger;
  const homeDomain = options.homeDomain ?? DEFAULT_HOME_DOMAIN;
  const webAuthDomain = options.webAuthDomain ?? homeDomain;

  if (!options.homeDomain && process.env.NODE_ENV === 'production') {
    logger.warn(
      `sep10-auth: generateChallenge is using the default homeDomain "${DEFAULT_HOME_DOMAIN}" ` +
        'in a production environment. Pass an explicit `homeDomain` option matching your deployed domain.',
      { homeDomain: DEFAULT_HOME_DOMAIN },
    );
  }
  assertBareDomain('homeDomain', homeDomain);
  assertBareDomain('webAuthDomain', webAuthDomain);

  const hasClientDomain = options.clientDomain != null;
  const hasClientSigningKey = options.clientSigningKey != null;
  if (hasClientDomain !== hasClientSigningKey) {
    throw new Error('sep10-auth: clientDomain and clientSigningKey must both be provided together');
  }
  if (hasClientDomain) {
    assertBareDomain('clientDomain', options.clientDomain as string);
  }
  if (hasClientSigningKey && !StrKey.isValidEd25519PublicKey(options.clientSigningKey as string)) {
    throw new Error(
      `sep10-auth: clientSigningKey must be a valid Stellar Ed25519 public key (G...), got "${options.clientSigningKey}"`,
    );
  }

  if (options.memo != null && clientAddress.startsWith('M')) {
    throw new MemoWithMuxedAccountError();
  }

  if (options.memo != null && (!/^\d+$/.test(options.memo) || BigInt(options.memo) > MAX_UINT64)) {
    throw new InvalidMemoError(options.memo);
  }

  warnIfDefaultNetworkPassphrase(options.networkPassphrase, 'generateChallenge', logger);
  const networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
  const timeoutSeconds = options.timeoutSec ?? options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  if (
    !Number.isFinite(timeoutSeconds) ||
    !Number.isInteger(timeoutSeconds) ||
    timeoutSeconds <= 0 ||
    timeoutSeconds > MAX_TIMEOUT_SECONDS
  ) {
    throw new InvalidTimeoutError(timeoutSeconds);
  }

  logger.debug('sep10-auth: generating challenge', { clientAddress, homeDomain, webAuthDomain });

  const transactionXDR = WebAuth.buildChallengeTx(
    serverKeypair,
    clientAddress,
    homeDomain,
    timeoutSeconds,
    networkPassphrase,
    webAuthDomain,
    options.memo ?? null,
    options.clientDomain ?? null,
    options.clientSigningKey ?? null,
  );

  const expiresAt = new Date(Date.now() + timeoutSeconds * 1000);
  logger.info('sep10-auth: challenge generated', { clientAddress, expiresAt });

  return {
    transactionXDR,
    networkPassphrase,
    expiresAt,
  };
}
