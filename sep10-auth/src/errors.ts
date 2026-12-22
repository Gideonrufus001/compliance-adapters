/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * All machine-readable error codes produced by sep10-auth components.
 *
 * | Code                       | HTTP | Producer        | Meaning                                                    |
 * |----------------------------|------|-----------------|------------------------------------------------------------|
 * | `missing_token`            | 401  | middleware      | `Authorization` header absent or not a Bearer token        |
 * | `malformed_token`          | 401  | middleware      | Bearer token present but structurally invalid              |
 * | `token_too_large`          | 401  | middleware      | Bearer token exceeds the configured `maxTokenLength`       |
 * | `invalid_token`            | 401  | middleware      | Token failed SEP-10 challenge verification                 |
 * | `token_revoked`            | 401  | middleware      | Token or address has been explicitly revoked               |
 * | `account_load_failed`      | 503  | middleware/router | Account loader could not fetch the client account           |
 * | `rate_limit_exceeded`      | 429  | rate-limiter    | Client has sent too many requests in the current window    |
 * | `missing_account`          | 400  | router GET      | Required `account` query parameter absent                  |
 * | `invalid_account`          | 400  | router GET      | `account` is not a valid Stellar G-address                 |
 * | `invalid_home_domain`      | 400  | router GET      | `home_domain` value is not configured on this server       |
 * | `client_domain_unsupported`| 400  | router GET      | `client_domain` supplied but no resolver configured        |
 * | `invalid_client_domain`    | 400  | router GET      | `client_domain` signing key could not be resolved          |
 * | `invalid_memo`             | 400  | router GET      | `memo` parameter is not a valid numeric memo               |
 * | `memo_with_muxed_account`  | 400  | router GET      | `memo` cannot be combined with a muxed (M...) account      |
 * | `invalid_domain`           | 400  | router GET      | A domain parameter failed bare-domain validation           |
 * | `missing_transaction`      | 400  | router POST     | Required `transaction` body parameter absent               |
 * | `transaction_too_large`    | 400  | router POST     | `transaction` XDR exceeds the configured max length        |
 * | `invalid_transaction`      | 400  | router POST     | Challenge XDR failed SEP-10 verification                   |
 * | `account_load_failed`      | 503  | router POST     | Account loader could not fetch the client account           |
 *
 * @example
 * ```ts
 * import type { Sep10ErrorCode } from 'sep10-auth';
 *
 * function httpStatusFor(code: Sep10ErrorCode): number {
 *   switch (code) {
 *     case 'rate_limit_exceeded':
 *       return 429;
 *     case 'missing_account':
 *     case 'invalid_account':
 *       return 400;
 *     default:
 *       return 401;
 *   }
 * }
 *
 * console.log(httpStatusFor('invalid_token')); // 401
 * ```
 */
export type Sep10ErrorCode =
  // middleware
  | 'missing_token'
  | 'malformed_token'
  | 'token_too_large'
  | 'invalid_token'
  | 'token_revoked'
  | 'account_load_failed'
  // rate-limiter
  | 'rate_limit_exceeded'
  // router — GET /auth
  | 'missing_account'
  | 'invalid_account'
  | 'invalid_home_domain'
  | 'client_domain_unsupported'
  | 'invalid_client_domain'
  | 'invalid_memo'
  | 'memo_with_muxed_account'
  | 'invalid_domain'
  // router — POST /auth
  | 'missing_transaction'
  | 'transaction_too_large'
  | 'invalid_transaction';

/**
 * Single source of truth mapping every {@link Sep10ErrorCode} to its HTTP
 * status code. Adapters use this map instead of inferring a status from
 * human-readable reason strings.
 */
export const SEP10_ERROR_STATUS: Readonly<Record<Sep10ErrorCode, number>> = {
  missing_token: 401,
  malformed_token: 401,
  token_too_large: 401,
  invalid_token: 401,
  token_revoked: 401,
  account_load_failed: 503,
  rate_limit_exceeded: 429,
  missing_account: 400,
  invalid_account: 400,
  invalid_home_domain: 400,
  client_domain_unsupported: 400,
  invalid_client_domain: 400,
  invalid_memo: 400,
  invalid_domain: 400,
  missing_transaction: 400,
  transaction_too_large: 400,
  invalid_transaction: 400,
};

/**
 * Returns the HTTP status for a {@link Sep10ErrorCode} from the shared
 * {@link SEP10_ERROR_STATUS} map.
 */
export function getErrorStatus(code: Sep10ErrorCode): number {
  return SEP10_ERROR_STATUS[code];
}

/**
 * Standardized JSON error body returned by all sep10-auth components.
 *
 * Every error response from the middleware, rate limiter, and router uses
 * this shape so clients can handle errors uniformly without special-casing
 * each component.
 *
 * @example
 * ```json
 * {
 *   "error": "Bearer token has expired",
 *   "code": "invalid_token",
 *   "details": { "reason": "Transaction has expired" }
 * }
 * ```
 *
 * @example
 * ```ts
 * import type { Sep10ErrorBody } from 'sep10-auth';
 *
 * const res = await fetch('/auth?account=GABC...');
 * if (!res.ok) {
 *   const body = (await res.json()) as Sep10ErrorBody;
 *   console.error(`[${body.code}] ${body.error}`, body.details);
 * }
 * ```
 */
export interface Sep10ErrorBody {
  /**
   * Human-readable error message. This text is intended for developers and
   * may change between releases; do not build logic on this string. Use
   * `code` for programmatic branching instead.
   */
  error: string;
  /**
   * Machine-readable error code. Stable across releases; safe to use in
   * client error-handling logic. See {@link Sep10ErrorCode} for the full list.
   */
  code: Sep10ErrorCode;
  /**
   * Optional structured context that provides extra information about the
   * error (e.g. the field that failed validation or the retry window). The
   * shape is code-specific and documented alongside each {@link Sep10ErrorCode}.
   */
  details?: Record<string, unknown>;
}

/**
 * Constructs a {@link Sep10ErrorBody} object.
 *
 * @param error   Human-readable message.
 * @param code    Machine-readable {@link Sep10ErrorCode}.
 * @param details Optional structured context.
 *
 * @example
 * ```ts
 * import { makeErrorBody } from 'sep10-auth';
 *
 * const body = makeErrorBody(
 *   'Account parameter is required',
 *   'missing_account',
 * );
 * // { error: 'Account parameter is required', code: 'missing_account' }
 * ```
 *
 * @example
 * ```ts
 * import { makeErrorBody } from 'sep10-auth';
 *
 * const body = makeErrorBody(
 *   'Too many requests',
 *   'rate_limit_exceeded',
 *   { retryAfter: 30 },
 * );
 * // { error: 'Too many requests', code: 'rate_limit_exceeded', details: { retryAfter: 30 } }
 * ```
 */
export function makeErrorBody(
  error: string,
  code: Sep10ErrorCode,
  details?: Record<string, unknown>,
): Sep10ErrorBody {
  const body: Sep10ErrorBody = { error, code };
  if (details !== undefined) body.details = details;
  return body;
}
