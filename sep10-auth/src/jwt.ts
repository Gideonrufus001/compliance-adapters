/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { createHmac, timingSafeEqual } from 'crypto';

export interface JwtPayload {
  sub: string;
  iss?: string;
  iat?: number;
  exp?: number;
  [claim: string]: unknown;
}

export interface VerifyJwtOptions {
  secret: string;
  issuer?: string;
}

function encode(value: string): string {
  return Buffer.from(value).toString('base64url');
}

function decodeJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

/** Verify an HS256 JWT, returning its claims or `null` when invalid/expired. */
export function verifyJwt(token: string, options: VerifyJwtOptions): JwtPayload | null {
  if (!options.secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) return null;

  try {
    const header = decodeJson(parts[0]);
    const payload = decodeJson(parts[1]);
    if (!header || typeof header !== 'object' || (header as { alg?: unknown }).alg !== 'HS256') {
      return null;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const claims = payload as Record<string, unknown>;
    if (typeof claims.sub !== 'string' || !claims.sub) return null;
    if (options.issuer !== undefined && claims.iss !== options.issuer) return null;
    if (claims.exp !== undefined && (typeof claims.exp !== 'number' || Date.now() >= claims.exp * 1000)) {
      return null;
    }
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || Date.now() < claims.nbf * 1000)) {
      return null;
    }

    const expected = createHmac('sha256', options.secret).update(`${parts[0]}.${parts[1]}`).digest();
    const actual = Buffer.from(parts[2], 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    return claims as JwtPayload;
  } catch {
    return null;
  }
}

/** Create an HS256 JWT for an authenticated Stellar address. */
export function signJwt(
  address: string,
  options: { secret: string; issuer?: string; expiresInSeconds?: number },
): string {
  if (!options.secret) throw new Error('sep10-auth: JWT secret must be non-empty');
  if (!address) throw new Error('sep10-auth: JWT subject must be non-empty');
  const now = Math.floor(Date.now() / 1000);
  const header = encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = encode(JSON.stringify({
    sub: address,
    ...(options.issuer ? { iss: options.issuer } : {}),
    iat: now,
    ...(options.expiresInSeconds !== undefined ? { exp: now + options.expiresInSeconds } : {}),
  }));
  const unsigned = `${header}.${payload}`;
  const signature = createHmac('sha256', options.secret).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}
