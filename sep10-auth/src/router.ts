/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import type { RequestHandler, Router } from 'express';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { type Logger, noopLogger } from '@compliance-adapters/logger';
import {
  generateChallenge,
  InvalidClientAddressError,
  InvalidDomainError,
  InvalidMemoError,
  MemoWithMuxedAccountError,
  assertBareDomain,
  warnIfDefaultNetworkPassphrase,
} from './challenge';
import { verifyChallenge, AccountLoader } from './verify';
import { assertJwtSecret, issueJwt } from './jwt';
import { rateLimiter, RateLimiterOptions } from './rate-limiter';
import { makeErrorBody } from './errors';
import {
  createCachedClientSigningKeyResolver,
  type ClientDomainCacheOptions,
} from './clientDomainCache';

/**
 * Optional CORS behaviour for the SEP-10 `/auth` routes, including the
 * `OPTIONS` preflight. Mirrors the commonly used `cors` package option names so
 * deployments can keep a single configuration style.
 */
export interface Sep10CorsOptions {
  /**
   * Allowed origin(s), or a predicate returning `true` for an allowed origin.
   * With the default `*`, the request origin is reflected when `credentials`
   * is enabled (browsers reject `*` together with credentials).
   * @default '*'
   */
  origin?: string | string[] | ((origin: string) => boolean);
  /** Methods advertised on preflight. @default ['GET', 'POST', 'OPTIONS'] */
  methods?: string[];
  /**
   * Headers advertised on preflight. When omitted, the headers requested by
   * the browser are echoed; if the request does not ask for any,
   * `Authorization, Content-Type` is advertised.
   */
  allowedHeaders?: string[];
  /** Response headers browser code may read. */
  exposedHeaders?: string[];
  /** Send `Access-Control-Allow-Credentials: true`. @default false */
  credentials?: boolean;
  /** Preflight cache lifetime in seconds. */
  maxAge?: number;
}

export interface Sep10RouterOptions {
  /** Server keypair used to sign challenge transactions. Must be able to sign. */
  serverKeypair: Keypair;
  /**
   * Home domain(s) this server authenticates for. The first one is used when a
   * `GET /auth` request omits `home_domain`.
   */
  homeDomain: string | string[];
  /** Web-auth domain(s) embedded in challenges. @default the first home domain */
  webAuthDomain?: string | string[];
  /**
   * Mount path for both SEP-10 endpoints. Set this when the anchor publishes a
   * custom `WEB_AUTH_ENDPOINT` (for example `/api/v1/webauth`).
   * @default '/auth'
   */
  path?: string;
  /** @default Networks.TESTNET */
  networkPassphrase?: string;
  /** Challenge validity in seconds. @default 300 */
  challengeTimeoutSeconds?: number;
  /**
   * Extra clock-skew tolerance in seconds, forwarded to `verifyChallenge` on
   * `POST /auth`. Widens the SDK's built-in time-bounds grace window
   * symmetrically for clients whose clocks drift. Must be finite and
   * non-negative. @default 0
   */
  clockSkewToleranceSec?: number;
  /**
   * Enables CORS on the `/auth` routes, including `OPTIONS` preflight handling.
   * `true` uses permissive defaults; pass an object to restrict origins,
   * methods or headers. Disabled by default — the `cors` package can also be
   * mounted ahead of this router instead. @default false
   */
  cors?: boolean | Sep10CorsOptions;
  /**
   * Options for the built-in {@link rateLimiter}, which guards both endpoints.
   * Pass `false` to mount the router without one.
   */
  rateLimit?: RateLimiterOptions | false;
  /** HMAC secret for the built-in JWT issuer. Required unless `issueToken` is set. */
  jwtSecret?: string | Buffer;
  /** @default 86400 */
  jwtExpiresInSeconds?: number;
  /** The JWT `iss` claim. @default `https://<first home domain>` */
  jwtIssuer?: string;
  /**
   * Replaces the built-in JWT issuer. Called with the SEP-10 token subject
   * (`G...`, or `G...:memo` for a shared account) after a challenge verifies
   * successfully. The raw memo is also available in `context`.
   */
  issueToken?: (
    account: string,
    context: { clientDomain?: string; memo?: string; transaction: string },
  ) => string | Promise<string>;
  /**
   * Resolves the `SIGNING_KEY` published on `<clientDomain>/.well-known/stellar.toml`.
   * Without it, `GET /auth` rejects requests carrying a `client_domain`.
   */
  resolveClientSigningKey?: (clientDomain: string) => string | Promise<string>;
  /**
   * TTL cache settings applied to `resolveClientSigningKey` lookups (#993).
   * @default 5 minute TTL, 100 entries, no metrics.
   */
  clientDomainCache?: ClientDomainCacheOptions;
  /** Maximum accepted length of the posted transaction. @default 8192 */
  maxTransactionLength?: number;
  /**
   * Optional account loader for on-ledger signer / threshold verification of
   * the client account during `POST /auth` challenge verification. When
   * provided, the challenge signatures are verified against the account's
   * on-ledger signer set and medium threshold (SEP-10 for existing accounts).
   * When the account doesn't exist on the ledger, falls back to the master-key
   * check. See {@link verifyChallenge}'s `accountLoader` option for details.
   */
  accountLoader?: AccountLoader;
  logger?: Logger;
}

const DEFAULT_MAX_TRANSACTION_LENGTH = 8192;

/**
 * Returns the first non-empty string from a query/body value, which may be a
 * string or an array of strings.
 *
 * @example
 * ```ts
 * firstString(['abc', 'def']); // 'abc'
 * firstString('');             // undefined
 * firstString(undefined);      // undefined
 * ```
 */
function firstString(value: unknown): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' && v !== '' ? v : undefined;
}

const DEFAULT_CORS_METHODS = ['GET', 'POST', 'OPTIONS'];
const DEFAULT_CORS_HEADERS = ['Authorization', 'Content-Type'];

/**
 * Small CORS handler for the auth routes. Handles the browser preflight
 * (`OPTIONS /auth`) without reaching the rate limiter or the GET/POST handlers,
 * and adds the usual response headers to real requests.
 */
function createCorsHandler(config: boolean | Sep10CorsOptions): RequestHandler {
  const options = typeof config === 'object' ? config : {};
  const allowedOrigin = options.origin ?? '*';
  const credentials = options.credentials ?? false;
  const methods = options.methods ?? DEFAULT_CORS_METHODS;

  return (req, res, next) => {
    const requestOrigin = req.headers.origin;
    if (requestOrigin) {
      let responseOrigin: string | undefined;
      if (allowedOrigin === '*') {
        // `*` is invalid together with credentials, so reflect the origin.
        responseOrigin = credentials ? requestOrigin : '*';
      } else if (typeof allowedOrigin === 'function') {
        responseOrigin = allowedOrigin(requestOrigin) ? requestOrigin : undefined;
      } else if (Array.isArray(allowedOrigin)) {
        responseOrigin = allowedOrigin.includes(requestOrigin) ? requestOrigin : undefined;
      } else {
        responseOrigin = allowedOrigin === requestOrigin ? requestOrigin : undefined;
      }

      if (responseOrigin) {
        res.setHeader('Access-Control-Allow-Origin', responseOrigin);
        if (responseOrigin !== '*') res.setHeader('Vary', 'Origin');
        if (credentials) res.setHeader('Access-Control-Allow-Credentials', 'true');
        if (options.exposedHeaders?.length) {
          res.setHeader('Access-Control-Expose-Headers', options.exposedHeaders.join(', '));
        }
      }
    }

    if (req.method !== 'OPTIONS') {
      next();
      return;
    }

    const requested = req.headers['access-control-request-headers'];
    const requestedHeaders =
      typeof requested === 'string'
        ? requested
            .split(',')
            .map((header) => header.trim())
            .filter(Boolean)
        : [];
    const headers =
      options.allowedHeaders ?? (requestedHeaders.length ? requestedHeaders : DEFAULT_CORS_HEADERS);

    res.setHeader('Access-Control-Allow-Methods', methods.join(', '));
    res.setHeader('Access-Control-Allow-Headers', headers.join(', '));
    if (options.maxAge !== undefined && Number.isFinite(options.maxAge) && options.maxAge >= 0) {
      res.setHeader('Access-Control-Max-Age', String(Math.floor(options.maxAge)));
    }
    res.status(204).end();
  };
}

/**
 * Creates an Express Router implementing the two SEP-10 endpoints:
 *
 * - `GET <path>?account=...&home_domain=...&client_domain=...&memo=...`
 *   responds `{ transaction, network_passphrase }`.
 * - `POST <path>` with `{ transaction }` (JSON or form-encoded) responds
 *   `{ token }`. `<path>` defaults to `/auth` and is set with the `path` option.
 *
 * Failures respond with `{ error: "<message>" }` as SEP-10 requires: `400` for
 * invalid requests and challenges, `429` from the rate limiter.
 *
 * @example
 * ```ts
 * import express from 'express';
 * import { Keypair, Networks } from '@stellar/stellar-sdk';
 * import { createSep10Router } from '@compliance/sep10-auth';
 *
 * const app = express();
 * app.use(createSep10Router({
 *   serverKeypair: Keypair.fromSecret(process.env.SEP10_SERVER_SECRET!),
 *   homeDomain: 'example.com',
 *   networkPassphrase: Networks.TESTNET,
 *   jwtSecret: process.env.SEP10_JWT_SECRET!,
 * }));
 * app.listen(3000);
 * ```
 *
 * @example
 * ```ts
 * // Custom token issuance and client-domain support instead of the built-in JWT issuer.
 * const router = createSep10Router({
 *   serverKeypair,
 *   homeDomain: ['example.com', 'auth.example.com'],
 *   issueToken: async (account, { clientDomain }) => mySigner.sign({ sub: account, clientDomain }),
 *   resolveClientSigningKey: async (domain) => fetchSigningKeyFromToml(domain),
 *   rateLimit: { windowMs: 60_000, max: 30 },
 * });
 * ```
 */
export function createSep10Router(options: Sep10RouterOptions): Router {
  const logger = options.logger ?? noopLogger;
  const homeDomains = Array.isArray(options.homeDomain) ? options.homeDomain : [options.homeDomain];
  if (homeDomains.length === 0 || homeDomains.some((d) => !d)) {
    throw new Error('sep10-auth: homeDomain must be a non-empty array of non-empty strings');
  }
  homeDomains.forEach((d) => assertBareDomain('homeDomain', d));

  const webAuthDomain = options.webAuthDomain ?? homeDomains[0];
  const webAuthDomains = Array.isArray(webAuthDomain) ? webAuthDomain : [webAuthDomain];
  if (webAuthDomains.length === 0 || webAuthDomains.some((d) => !d)) {
    throw new Error('sep10-auth: webAuthDomain must be a non-empty array of non-empty strings');
  }
  webAuthDomains.forEach((d) => assertBareDomain('webAuthDomain', d));

  if (!options.serverKeypair.canSign()) {
    throw new Error('sep10-auth: serverKeypair must be able to sign');
  }
  if (!options.issueToken && !options.jwtSecret) {
    throw new Error('sep10-auth: either jwtSecret or issueToken must be provided');
  }
  if (options.jwtSecret) {
    assertJwtSecret(options.jwtSecret);
  }
  if (options.jwtExpiresInSeconds !== undefined) {
    if (!Number.isInteger(options.jwtExpiresInSeconds) || options.jwtExpiresInSeconds <= 0) {
      throw new Error('sep10-auth: jwtExpiresInSeconds must be a positive integer');
    }
  }

  warnIfDefaultNetworkPassphrase(options.networkPassphrase, 'createSep10Router', logger);
  const networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
  const maxTransactionLength = options.maxTransactionLength ?? DEFAULT_MAX_TRANSACTION_LENGTH;
  const path = options.path ?? '/auth';
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new Error('sep10-auth: path must be an absolute path starting with "/"');
  }
  // Cache the configured resolver so repeated challenges for the same wallet
  // do not refetch its stellar.toml on every GET /auth (#993).
  const resolveClientSigningKey = options.resolveClientSigningKey
    ? createCachedClientSigningKeyResolver(
        options.resolveClientSigningKey,
        options.clientDomainCache,
      )
    : undefined;
  const issueToken =
    options.issueToken ??
    ((account, context) =>
      issueJwt({
        secret: options.jwtSecret as string | Buffer,
        issuer: options.jwtIssuer ?? `https://${homeDomains[0]}`,
        subject: account,
        expiresInSeconds: options.jwtExpiresInSeconds,
        jtiSource: context.transaction,
        clientDomain: context.clientDomain,
      }));

  // express is an optional peer dependency; load it only when a router is
  // actually built so importing this package never requires it.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const express = require('express') as typeof import('express');
  const router = express.Router();

  if (options.cors) {
    // Mounted first so preflights never consume rate-limit tokens or get
    // parsed as JSON/form bodies.
    router.use('/auth', createCorsHandler(options.cors));
  }

  if (options.rateLimit !== false) {
    router.use(path, rateLimiter(options.rateLimit ?? {}));
  }
  router.use(path, express.json(), express.urlencoded({ extended: false }));

  router.get(path, async (req, res, next) => {
    try {
      const account = firstString(req.query.account);
      if (!account) {
        res
          .status(400)
          .json(makeErrorBody('missing required "account" query parameter', 'missing_account'));
        return;
      }

      const homeDomain = firstString(req.query.home_domain) ?? homeDomains[0];
      if (!homeDomains.includes(homeDomain)) {
        res
          .status(400)
          .json(makeErrorBody('invalid "home_domain" query parameter', 'invalid_home_domain'));
        return;
      }

      const memo = firstString(req.query.memo);
      const clientDomain = firstString(req.query.client_domain);
      let clientSigningKey: string | undefined;
      if (clientDomain) {
        if (!resolveClientSigningKey) {
          res
            .status(400)
            .json(makeErrorBody('"client_domain" is not supported', 'client_domain_unsupported'));
          return;
        }
        try {
          assertBareDomain('client_domain', clientDomain);
          clientSigningKey = await resolveClientSigningKey(clientDomain);
        } catch (error) {
          logger.warn('sep10-auth: could not resolve client_domain signing key', {
            clientDomain,
            error,
          });
          res
            .status(400)
            .json(
              makeErrorBody('invalid "client_domain" query parameter', 'invalid_client_domain'),
            );
          return;
        }
      }

      const challenge = generateChallenge(account, options.serverKeypair, {
        homeDomain,
        webAuthDomain: webAuthDomains.includes(homeDomain) ? homeDomain : webAuthDomains[0],
        networkPassphrase,
        timeoutSeconds: options.challengeTimeoutSeconds,
        memo,
        clientDomain,
        clientSigningKey,
        logger,
      });

      res.json({
        transaction: challenge.transactionXDR,
        network_passphrase: challenge.networkPassphrase,
      });
    } catch (error) {
      if (error instanceof InvalidClientAddressError) {
        res.status(400).json(makeErrorBody('invalid "account" query parameter', 'invalid_account'));
        return;
      }
      if (error instanceof InvalidMemoError) {
        res.status(400).json(makeErrorBody('invalid "memo" query parameter', 'invalid_memo'));
        return;
      }
      if (error instanceof MemoWithMuxedAccountError) {
        res
          .status(400)
          .json(
            makeErrorBody(
              'invalid "memo" query parameter: a memo cannot be used with a muxed (M...) account; the mux id identifies the sub-user',
              'memo_with_muxed_account',
            ),
          );
        return;
      }
      if (error instanceof InvalidDomainError) {
        res.status(400).json(makeErrorBody('invalid domain parameter', 'invalid_domain'));
        return;
      }
      next(error);
    }
  });

  router.post(path, async (req, res, next) => {
    try {
      const transaction = firstString(req.body?.transaction);
      if (!transaction) {
        res
          .status(400)
          .json(makeErrorBody('missing required "transaction" parameter', 'missing_transaction'));
        return;
      }
      if (transaction.length > maxTransactionLength) {
        res.status(400).json(makeErrorBody('"transaction" is too large', 'transaction_too_large'));
        return;
      }

      const result = await verifyChallenge(transaction, {
        serverAccountId: options.serverKeypair.publicKey(),
        networkPassphrase,
        homeDomains,
        webAuthDomain: webAuthDomains,
        ...(options.accountLoader ? { accountLoader: options.accountLoader } : {}),
        ...(options.clockSkewToleranceSec !== undefined
          ? { clockSkewToleranceSec: options.clockSkewToleranceSec }
          : {}),
      });

      if (!result.valid) {
        logger.warn('sep10-auth: challenge verification failed', {
          errorCode: result.errorCode,
          reason: result.error,
        });
        if (result.errorCode === 'ACCOUNT_LOAD_FAILED') {
          res.status(503).json(makeErrorBody('account lookup unavailable', 'account_load_failed'));
          return;
        }
        res.status(400).json(makeErrorBody('invalid challenge transaction', 'invalid_transaction'));
        return;
      }

      // SEP-10 identifies sub-users of a shared account with `G...:memo`.
      const subject = result.memo ? `${result.address}:${result.memo}` : result.address;
      const token = await issueToken(subject, {
        clientDomain: result.clientDomain,
        memo: result.memo,
        transaction,
      });
      res.json({ token });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
