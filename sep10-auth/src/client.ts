/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { Keypair, Networks, Transaction, WebAuth, StellarToml } from '@stellar/stellar-sdk';
import { type Logger, noopLogger } from '@compliance-adapters/logger';
import { isValidStellarAddress } from '@compliance-adapters/shared';
import { assertBareDomain, warnIfDefaultNetworkPassphrase } from './challenge';

/**
 * Thrown by {@link authenticateWithSep10} when any step of the client flow
 * fails. The {@link Sep10ClientError.code | code} field is a stable string
 * identifying the failure category.
 *
 * @example
 * ```ts
 * import { authenticateWithSep10, Sep10ClientError } from 'sep10-auth';
 *
 * try {
 *   await authenticateWithSep10({ authEndpoint, keypair, homeDomain });
 * } catch (error) {
 *   if (error instanceof Sep10ClientError && error.code === 'NETWORK_MISMATCH') {
 *     console.error('Wrong network configured for this anchor');
 *   }
 * }
 * ```
 */
export class Sep10ClientError extends Error {
  /** Stable error code identifying the failure category. */
  readonly code: Sep10ClientErrorCode;

  constructor(message: string, code: Sep10ClientErrorCode) {
    super(message);
    this.name = 'Sep10ClientError';
    this.code = code;
  }
}

/**
 * Stable error codes used by {@link Sep10ClientError}.
 *
 * | Code | Meaning |
 * |------|---------|
 * | `INVALID_KEYPAIR` | The provided keypair cannot sign. |
 * | `INVALID_SERVER_ACCOUNT_ID` | The resolved or provided `serverAccountId` is not a valid Ed25519 public key. |
 * | `SERVER_KEY_NOT_FOUND` | No `SIGNING_KEY` found in the server's `stellar.toml`. |
 * | `TOML_RESOLUTION_FAILED` | The server's `stellar.toml` could not be fetched or parsed. |
 * | `CHALLENGE_REQUEST_FAILED` | The `GET /auth` request returned a non-200 status. |
 * | `NETWORK_MISMATCH` | The `network_passphrase` in the challenge response does not match the expected value. |
 * | `INVALID_SERVER_SIGNATURE` | The challenge transaction is not signed by the server, or the home/web-auth domain does not match. |
 * | `ACCOUNT_MISMATCH` | The challenge was built for a different account than the one requested. |
 * | `TOKEN_EXCHANGE_FAILED` | The `POST /auth` request returned a non-200 status. |
 * | `CLIENT_DOMAIN_SIGNER_REQUIRED` | `clientDomain` was provided without a `signClientDomain` callback. |
 * | `TIMEOUT` | A challenge or token exchange request exceeded the configured timeout. |
 *
 * @example
 * ```ts
 * import type { Sep10ClientErrorCode } from 'sep10-auth';
 *
 * function isRetryable(code: Sep10ClientErrorCode): boolean {
 *   return code === 'CHALLENGE_REQUEST_FAILED' || code === 'TOKEN_EXCHANGE_FAILED';
 * }
 * ```
 */
export type Sep10ClientErrorCode =
  | 'INVALID_KEYPAIR'
  | 'INVALID_SERVER_ACCOUNT_ID'
  | 'SERVER_KEY_NOT_FOUND'
  | 'TOML_RESOLUTION_FAILED'
  | 'CHALLENGE_REQUEST_FAILED'
  | 'NETWORK_MISMATCH'
  | 'INVALID_SERVER_SIGNATURE'
  | 'ACCOUNT_MISMATCH'
  | 'TOKEN_EXCHANGE_FAILED'
  | 'CLIENT_DOMAIN_SIGNER_REQUIRED'
  | 'TIMEOUT';

/**
 * Options accepted by {@link authenticateWithSep10}.
 *
 * @example
 * ```ts
 * import { Keypair, Networks } from '@stellar/stellar-sdk';
 * import type { AuthenticateWithSep10Options } from 'sep10-auth';
 *
 * const options: AuthenticateWithSep10Options = {
 *   authEndpoint: 'https://anchor.example.com/auth',
 *   keypair: Keypair.fromSecret(process.env.CLIENT_SECRET!),
 *   homeDomain: 'anchor.example.com',
 *   networkPassphrase: Networks.PUBLIC,
 * };
 * ```
 */
export interface AuthenticateWithSep10Options {
  /**
   * Full URL of the SEP-10 auth endpoint, e.g. `https://example.com/auth`.
   * The helper sends `GET {authEndpoint}?account=...` to fetch the challenge
   * and `POST {authEndpoint}` to exchange the signed challenge for a JWT.
   */
  authEndpoint: string;
  /**
   * Client keypair that will sign the challenge. Must be able to sign
   * (i.e. must contain a secret key).
   */
  keypair: Keypair;
  /**
   * Home domain to authenticate for. Sent as the `home_domain` query
   * parameter and used to validate the challenge's `home_domain` manage_data
   * operation.
   */
  homeDomain: string;
  /**
   * The wallet's client domain, for the SEP-10 client domain flow where a
   * wallet's client-domain server co-signs the challenge. When set, the
   * challenge is requested with `client_domain=<clientDomain>` and the
   * signed challenge is also co-signed by the client domain key via
   * {@link AuthenticateWithSep10Options.signClientDomain}.
   */
  clientDomain?: string;
  /**
   * Co-signs the challenge transaction with the client domain's `SIGNING_KEY`.
   * Required when {@link AuthenticateWithSep10Options.clientDomain} is set.
   * Receives the challenge transaction XDR and the active network passphrase,
   * and must return the signed transaction XDR.
   */
  signClientDomain?: (
    transactionXdr: string,
    networkPassphrase: string,
  ) => Promise<string> | string;
  /**
   * The server's public key (G...). Used to validate the server's signature
   * on the challenge transaction before the client signs it. If omitted,
   * the helper resolves it from the `SIGNING_KEY` field of the server's
   * `stellar.toml` at `https://<homeDomain>/.well-known/stellar.toml`.
   */
  serverAccountId?: string;
  /**
   * Network passphrase the challenge must be built for. The helper rejects
   * a challenge whose `network_passphrase` does not match this value.
   * @default `Networks.TESTNET`
   */
  networkPassphrase?: string;
  /**
   * Web-auth domain expected in the challenge's `web_auth_domain`
   * manage_data operation. Used together with {@link homeDomain} to validate
   * the server signature via `WebAuth.readChallengeTx`.
   * @default `homeDomain`
   */
  webAuthDomain?: string;
  /** Optional memo to include in the challenge request. */
  memo?: string;
  /**
   * Injectable `fetch` implementation. Defaults to the global `fetch`
   * (available in Node 20+). Pass a custom implementation for testing or
   * when you need to customise headers, timeouts, etc.
   */
  fetch?: typeof globalThis.fetch;
  /**
   * Request timeout in milliseconds for each HTTP request.
   * @default 10000
   */
  timeoutMs?: number;
  /**
   * Abort signal to cancel the authentication flow.
   */
  signal?: AbortSignal;
  /** Injectable logger (`debug` / `info` / `warn` / `error`). */
  logger?: Logger;
}

/**
 * Performs the SEP-10 client authentication flow end-to-end:
 *
 * 1. **Fetch** — sends `GET {authEndpoint}?account=<keypair.publicKey()>&home_domain=<homeDomain>`
 *    (plus `client_domain` and `memo` when provided) and receives
 *    `{ transaction, network_passphrase }`.
 * 2. **Validate** — verifies that the `network_passphrase` matches the expected
 *    value, then calls `WebAuth.readChallengeTx` to confirm the challenge
 *    transaction is signed by the server and carries the correct
 *    `home_domain` / `web_auth_domain`. The challenge account is also checked
 *    to match the requested account.
 * 3. **Sign** — signs the challenge transaction with the client keypair.
 * 4. **Exchange** — sends `POST {authEndpoint}` with the signed XDR and returns
 *    the JWT (`{ token }`) from the response.
 *
 * This helper is designed for server-to-server (anchor-to-anchor) integrations
 * where a Node.js service needs to authenticate against another server's
 * SEP-10 endpoint without a browser wallet.
 *
 * @example
 * ```ts
 * import { Keypair, Networks } from '@stellar/stellar-sdk';
 * import { authenticateWithSep10 } from 'sep10-auth';
 *
 * const keypair = Keypair.fromSecret(process.env.CLIENT_SECRET!);
 *
 * const token = await authenticateWithSep10({
 *   authEndpoint: 'https://anchor.example.com/auth',
 *   keypair,
 *   homeDomain: 'anchor.example.com',
 *   networkPassphrase: Networks.PUBLIC,
 * });
 *
 * // Use the JWT as a Bearer token for subsequent API calls:
 * // fetch('https://anchor.example.com/transactions', {
 * //   headers: { Authorization: `Bearer ${token}` },
 * // });
 * ```
 *
 * @example Client-domain flow with a custom fetch and logger
 * ```ts
 * import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
 * import { authenticateWithSep10 } from 'sep10-auth';
 *
 * const token = await authenticateWithSep10({
 *   authEndpoint: 'https://anchor.example.com/auth',
 *   keypair: Keypair.fromSecret(process.env.CLIENT_SECRET!),
 *   homeDomain: 'anchor.example.com',
 *   clientDomain: 'wallet.example.com',
 *   signClientDomain: async (transactionXdr, networkPassphrase) => {
 *     // Sign with the client domain key on your backend.
 *     return transactionXdr;
 *   },
 *   serverAccountId: 'G...SERVER_SIGNING_KEY',
 *   networkPassphrase: Networks.PUBLIC,
 *   fetch: myInstrumentedFetch,
 *   logger: console,
 * });
 * ```
 *
 * @throws {@link Sep10ClientError} on any failure, with a stable `code` field
 *   identifying the failure category.
 */
async function fetchWithTimeout(
  fetchFn: typeof globalThis.fetch,
  input: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<Response> {
  if ((timeoutMs <= 0 || !Number.isFinite(timeoutMs)) && !signal) {
    return fetchFn(input, init);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0 && Number.isFinite(timeoutMs)
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  const onAbort = () => {
    controller.abort(signal?.reason);
  };

  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    return await fetchFn(input, { ...(init ?? {}), signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      throw new Sep10ClientError(`Request timed out after ${timeoutMs}ms`, 'TIMEOUT');
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function authenticateWithSep10(
  options: AuthenticateWithSep10Options,
): Promise<string> {
  if (!options.keypair.canSign()) {
    throw new Sep10ClientError(
      'keypair must be able to sign — provide a keypair with a secret key',
      'INVALID_KEYPAIR',
    );
  }

  const logger = options.logger ?? noopLogger;
  const homeDomain = options.homeDomain;
  assertBareDomain('homeDomain', homeDomain);

  const webAuthDomain = options.webAuthDomain ?? homeDomain;
  assertBareDomain('webAuthDomain', webAuthDomain);

  if (options.clientDomain) {
    assertBareDomain('clientDomain', options.clientDomain);
    if (!options.signClientDomain) {
      throw new Sep10ClientError(
        'signClientDomain is required when clientDomain is set',
        'CLIENT_DOMAIN_SIGNER_REQUIRED',
      );
    }
  }

  warnIfDefaultNetworkPassphrase(options.networkPassphrase, 'authenticateWithSep10', logger);
  const networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const account = options.keypair.publicKey();

  // Resolve the server's signing key, either from the option or stellar.toml.
  let serverAccountId = options.serverAccountId;
  if (!serverAccountId) {
    logger.debug('sep10-auth: resolving server signing key from stellar.toml', { homeDomain });
    try {
      const toml = await StellarToml.Resolver.resolve(homeDomain);
      serverAccountId = toml.SIGNING_KEY;
    } catch (error) {
      throw new Sep10ClientError(
        `Failed to resolve stellar.toml for ${homeDomain}: ${error instanceof Error ? error.message : String(error)}`,
        'TOML_RESOLUTION_FAILED',
      );
    }
    if (!serverAccountId) {
      throw new Sep10ClientError(
        `No SIGNING_KEY found in stellar.toml for ${homeDomain}`,
        'SERVER_KEY_NOT_FOUND',
      );
    }
  }

  if (!isValidStellarAddress(serverAccountId)) {
    throw new Sep10ClientError(
      `Invalid serverAccountId: ${serverAccountId}`,
      'INVALID_SERVER_ACCOUNT_ID',
    );
  }

  // 1. Fetch the challenge.
  const challengeUrl = new URL(options.authEndpoint);
  challengeUrl.searchParams.set('account', account);
  challengeUrl.searchParams.set('home_domain', homeDomain);
  if (options.clientDomain) {
    challengeUrl.searchParams.set('client_domain', options.clientDomain);
  }
  if (options.memo) {
    challengeUrl.searchParams.set('memo', options.memo);
  }

  const challengeUrlString = challengeUrl.toString();
  logger.debug('sep10-auth: fetching challenge', { challengeUrl: challengeUrlString, account });

  let getRes: Response;
  try {
    getRes = await fetchWithTimeout(
      fetchFn,
      challengeUrlString,
      undefined,
      timeoutMs,
      options.signal,
    );
  } catch (error) {
    if (error instanceof Sep10ClientError) throw error;
    throw new Sep10ClientError(
      `Challenge request failed: ${error instanceof Error ? error.message : String(error)}`,
      'CHALLENGE_REQUEST_FAILED',
    );
  }
  if (!getRes.ok) {
    const body = await getRes.json().catch(() => ({}));
    throw new Sep10ClientError(
      `Challenge request failed (${getRes.status}): ${(body as { error?: string }).error ?? getRes.statusText}`,
      'CHALLENGE_REQUEST_FAILED',
    );
  }

  let challengeBody: unknown;
  try {
    challengeBody = await getRes.json();
  } catch (error) {
    throw new Sep10ClientError(
      `Challenge response was not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      'CHALLENGE_REQUEST_FAILED',
    );
  }

  if (
    !challengeBody ||
    typeof challengeBody !== 'object' ||
    typeof (challengeBody as { transaction?: unknown }).transaction !== 'string' ||
    (challengeBody as { transaction: string }).transaction.length === 0 ||
    typeof (challengeBody as { network_passphrase?: unknown }).network_passphrase !== 'string'
  ) {
    throw new Sep10ClientError(
      'Challenge response is missing required string fields: transaction, network_passphrase',
      'CHALLENGE_REQUEST_FAILED',
    );
  }

  const challenge = challengeBody as { transaction: string; network_passphrase: string };

  // 2. Validate the network passphrase.
  if (challenge.network_passphrase !== networkPassphrase) {
    throw new Sep10ClientError(
      `Network passphrase mismatch: expected "${networkPassphrase}", got "${challenge.network_passphrase}"`,
      'NETWORK_MISMATCH',
    );
  }

  // 3. Validate the server signature before signing.
  logger.debug('sep10-auth: validating server signature', { serverAccountId });
  let clientAccountID: string;
  try {
    const result = WebAuth.readChallengeTx(
      challenge.transaction,
      serverAccountId,
      networkPassphrase,
      homeDomain,
      webAuthDomain,
    );
    clientAccountID = result.clientAccountID;
  } catch (error) {
    throw new Sep10ClientError(
      `Server signature validation failed: ${error instanceof Error ? error.message : String(error)}`,
      'INVALID_SERVER_SIGNATURE',
    );
  }

  if (clientAccountID !== account) {
    throw new Sep10ClientError(
      `Challenge account mismatch: expected "${account}", got "${clientAccountID}"`,
      'ACCOUNT_MISMATCH',
    );
  }

  // 4. Sign the challenge.
  const tx = new Transaction(challenge.transaction, networkPassphrase);
  tx.sign(options.keypair);
  let signedXDR = tx.toXDR();

  if (options.clientDomain && options.signClientDomain) {
    signedXDR = await options.signClientDomain(signedXDR, networkPassphrase);
  }

  // 5. Exchange the signed challenge for a JWT.
  logger.debug('sep10-auth: submitting signed challenge');
  let postRes: Response;
  try {
    postRes = await fetchWithTimeout(
      fetchFn,
      options.authEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: signedXDR }),
      },
      timeoutMs,
      options.signal,
    );
  } catch (error) {
    if (error instanceof Sep10ClientError) throw error;
    throw new Sep10ClientError(
      `Token exchange failed: ${error instanceof Error ? error.message : String(error)}`,
      'TOKEN_EXCHANGE_FAILED',
    );
  }

  if (!postRes.ok) {
    const body = await postRes.json().catch(() => ({}));
    throw new Sep10ClientError(
      `Token exchange failed (${postRes.status}): ${(body as { error?: string }).error ?? postRes.statusText}`,
      'TOKEN_EXCHANGE_FAILED',
    );
  }

  let resultBody: unknown;
  try {
    resultBody = await postRes.json();
  } catch (error) {
    throw new Sep10ClientError(
      `Token response was not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      'TOKEN_EXCHANGE_FAILED',
    );
  }

  if (
    !resultBody ||
    typeof resultBody !== 'object' ||
    typeof (resultBody as { token?: unknown }).token !== 'string' ||
    (resultBody as { token: string }).token.length === 0
  ) {
    throw new Sep10ClientError(
      'Token response is missing required string field: token',
      'TOKEN_EXCHANGE_FAILED',
    );
  }

  const result = resultBody as { token: string };
  logger.info('sep10-auth: authentication successful', { account });
  return result.token;
}
