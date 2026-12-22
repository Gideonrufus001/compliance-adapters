/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';

export interface TokenClaims {
  sub: string;
  exp: number;
  client_domain?: string;
  jti?: string;
}

export interface IntrospectionResult {
  active: boolean;
  sub?: string;
  exp?: number;
  client_domain?: string;
}

export interface IssueJwtOptions {
  /** HMAC secret used to sign the token (HS256). */
  secret: string | Buffer;
  /** The `iss` claim: a URI identifying the issuer, e.g. `https://example.com`. */
  issuer: string;
  /** The authenticated Stellar account (the `sub` claim). */
  subject: string;
  /** Token lifetime in seconds. @default 86400 */
  expiresInSeconds?: number;
  /** The `jti` claim. Defaults to a random UUID when `jtiSource` is not provided. */
  jtiSource?: string;
  /** The wallet's client domain, copied into the `client_domain` claim when set. */
  clientDomain?: string;
  /** Current time in milliseconds since the epoch. Injectable for tests. */
  now?: number;
}

/**
 * Claims carried by a compact JWT handled by {@link issueToken} and
 * {@link verifyToken}. Extra claims are preserved by {@link introspectToken}.
 */
export interface TokenClaims {
  iss?: string;
  sub?: string;
  iat?: number;
  exp: number;
  jti?: string;
  client_domain?: string;
  [claim: string]: unknown;
}

/** Result returned by {@link introspectToken} (RFC 7662 style). */
export interface IntrospectionResult {
  active: boolean;
  sub?: string;
  exp?: number;
  client_domain?: string;
}

const DEFAULT_EXPIRES_IN_SECONDS = 24 * 60 * 60;
const MIN_JWT_SECRET_BYTES = 32;

export function assertJwtSecret(secret: string | Buffer): void {
  const byteLength =
    typeof secret === 'string' ? Buffer.byteLength(secret, 'utf8') : secret.byteLength;
  if (byteLength < MIN_JWT_SECRET_BYTES) {
    throw new Error(`sep10-auth: jwtSecret must be at least ${MIN_JWT_SECRET_BYTES} bytes`);
  }
}

function assertPositiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`sep10-auth: ${name} must be a positive integer`);
  }
  return value;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Issues a SEP-10 session JWT (HS256) for an authenticated Stellar account.
 *
 * The claims follow SEP-10 §Token: `iss`, `sub`, `iat`, `exp`, `jti` and the
 * optional `client_domain`.
 *
 * @example
 * ```ts
 * const token = issueJwt({
 *   secret: process.env.JWT_SECRET!,
 *   issuer: 'https://example.com',
 *   subject: 'GABCD...XYZ',
 *   clientDomain: 'wallet.example.com',
 * });
 * ```
 */
export function issueJwt(options: IssueJwtOptions): string {
  assertJwtSecret(options.secret);
  const iat = Math.floor((options.now ?? Date.now()) / 1000);
  const expiresInSeconds = assertPositiveInteger(
    'expiresInSeconds',
    options.expiresInSeconds ?? DEFAULT_EXPIRES_IN_SECONDS,
  );
  const claims: Record<string, unknown> = {
    iss: options.issuer,
    sub: options.subject,
    iat,
    exp: iat + expiresInSeconds,
    jti: createHash('sha256')
      .update(options.jtiSource ?? randomUUID())
      .digest('hex'),
  };
  if (options.clientDomain) {
    claims.client_domain = options.clientDomain;
  }

  const signingInput = `${base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${base64url(
    JSON.stringify(claims),
  )}`;
  const signature = createHmac('sha256', options.secret).update(signingInput).digest();
  return `${signingInput}.${base64url(signature)}`;
}

const REVOKED_PREFIX = 'revoked:';

function fromBase64url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function sign(payload: string, secret: string): string {
  return base64url(createHmac('sha256', secret).update(payload).digest());
}

export function issueToken(claims: TokenClaims, secret: string): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify(claims));
  const payload = `${header}.${body}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function verifyToken(token: string, secret: string): TokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expected = sign(`${header}.${body}`, secret);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  let claims: TokenClaims;
  try {
    claims = JSON.parse(fromBase64url(body).toString('utf8'));
  } catch {
    return null;
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) {
    return null;
  }
  return claims;
}

export interface TokenRevocationStore {
  isRevoked(jti: string): Promise<boolean> | boolean;
  revoke(jti: string, exp: number): Promise<void> | void;
}

export function createMemoryRevocationStore(): TokenRevocationStore {
  const revoked = new Map<string, number>();
  const prune = (now: number = Date.now()): void => {
    for (const [key, exp] of revoked) {
      if (exp * 1000 <= now) {
        revoked.delete(key);
      }
    }
  };
  return {
    isRevoked(jti: string): boolean {
      const exp = revoked.get(jti);
      if (exp === undefined) return false;
      if (exp * 1000 <= Date.now()) {
        revoked.delete(jti);
        return false;
      }
      return true;
    },
    revoke(jti: string, exp: number): void {
      prune();
      if (exp * 1000 <= Date.now()) {
        return;
      }
      revoked.set(jti, exp);
    },
  };
}

export async function introspectToken(
  token: string,
  secret: string,
  store: TokenRevocationStore,
): Promise<IntrospectionResult> {
  const claims = verifyToken(token, secret);
  if (!claims) return { active: false };
  if (claims.jti && (await store.isRevoked(claims.jti))) {
    return { active: false };
  }
  return {
    active: true,
    sub: claims.sub,
    exp: claims.exp,
    client_domain: claims.client_domain,
  };
}

export function isAuthorizedIntrospectionCaller(
  providedSecret: string | undefined,
  expectedSecret: string,
): boolean {
  if (!providedSecret || !expectedSecret) return false;
  const a = Buffer.from(providedSecret);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export { REVOKED_PREFIX };
