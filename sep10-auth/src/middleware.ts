/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { RequestHandler } from 'express';
import { StrKey } from '@stellar/stellar-sdk';
import { type Logger, noopLogger } from '@compliance-adapters/logger';
import { verifyChallenge, VerifyChallengeOptions } from './verify';
import { RevocationStore } from './revocation';
import { assertBareDomain } from './challenge';
import { verifyJwt } from './jwt';

declare global {
  namespace Express {
    interface Request {
      stellarAddress?: string;
    }
  }
}

export interface Sep10MiddlewareOptions extends VerifyChallengeOptions {
  /**
   * Optional store consulted after a challenge verifies successfully, to
   * reject addresses revoked before their challenge naturally expired.
   */
  revocationStore?: RevocationStore;
  /** Optional injectable logger for observability. Nothing is logged if omitted. */
  logger?: Logger;
  /**
   * Maximum accepted length (in characters) of the bearer token, rejected
   * with 401 before XDR parsing is attempted. A signed SEP-10 challenge XDR
   * has a well-known bounded size, so this guards against unauthenticated
   * callers forcing expensive XDR-parsing work with oversized garbage input.
   * @default 8192
   */
  maxTokenLength?: number;
}

const DEFAULT_MAX_TOKEN_LENGTH = 8192;

export interface JwtMiddlewareOptions {
  secret: string;
  issuer?: string;
  revocationStore?: RevocationStore;
  logger?: Logger;
  maxTokenLength?: number;
}

/** Authenticate requests carrying a JWT issued after successful SEP-10 verification. */
export function createJwtMiddleware(options: JwtMiddlewareOptions): RequestHandler {
  if (!options.secret) throw new Error('sep10-auth: JWT secret must be non-empty');
  const logger = options.logger ?? noopLogger;
  const maxTokenLength = options.maxTokenLength ?? DEFAULT_MAX_TOKEN_LENGTH;

  return async (req, res, next) => {
    const authHeader = req.header('Authorization') ?? '';
    const match = /^Bearer ([^\s]+)$/i.exec(authHeader);
    const token = match?.[1];
    if (!token) {
      res.status(401).json({ error: 'unauthorized', reason: 'missing bearer token' });
      return;
    }
    if (token.length > maxTokenLength) {
      res.status(401).json({ error: 'unauthorized', reason: 'bearer token too large' });
      return;
    }

    const payload = verifyJwt(token, options);
    if (!payload) {
      logger.warn('sep10-auth: JWT verification failed', { ip: req.ip, path: req.path });
      res.status(401).json({ error: 'unauthorized', reason: 'invalid bearer token' });
      return;
    }
    if (options.revocationStore) {
      try {
        if (await options.revocationStore.isRevoked(payload.sub)) {
          res.status(401).json({ error: 'unauthorized', reason: 'address revoked' });
          return;
        }
      } catch (error) {
        logger.error('sep10-auth: revocation store lookup failed', error);
        next(error);
        return;
      }
    }
    req.stellarAddress = payload.sub;
    logger.debug('sep10-auth: request authenticated', { address: payload.sub, path: req.path });
    next();
  };
}

// Reference pattern for authenticating directly with the raw signed SEP-10
// challenge XDR. For subsequent requests, use createJwtMiddleware.
export function createSep10Middleware(options: Sep10MiddlewareOptions): RequestHandler {
  const logger = options.logger ?? noopLogger;
  const maxTokenLength = options.maxTokenLength ?? DEFAULT_MAX_TOKEN_LENGTH;

  // Validate required configuration at construction time to catch
  // misconfiguration early rather than on first request.
  if (!StrKey.isValidEd25519PublicKey(options.serverAccountId)) {
    throw new Error(
      `sep10-auth: Invalid serverAccountId: ${options.serverAccountId}`,
    );
  }

  const homeDomains = Array.isArray(options.homeDomains)
    ? options.homeDomains
    : [options.homeDomains];
  if (homeDomains.length === 0 || homeDomains.some((d) => !d)) {
    throw new Error('sep10-auth: homeDomains must be a non-empty array of non-empty strings');
  }
  homeDomains.forEach((d) => assertBareDomain('homeDomains', d));

  const webAuthDomains = Array.isArray(options.webAuthDomain)
    ? options.webAuthDomain
    : [options.webAuthDomain];
  if (webAuthDomains.length === 0 || webAuthDomains.some((d) => !d)) {
    throw new Error('sep10-auth: webAuthDomain must be a non-empty array of non-empty strings');
  }
  webAuthDomains.forEach((d) => assertBareDomain('webAuthDomain', d));

  return async (req, res, next) => {
    const authHeader = req.header('Authorization') ?? '';
    const [scheme, token] = authHeader.split(' ');

    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      logger.warn('sep10-auth: missing or malformed bearer token', {
        ip: req.ip,
        path: req.path,
      });
      res.status(401).json({ error: 'unauthorized', reason: 'missing bearer token' });
      return;
    }

    if (token.length > maxTokenLength) {
      logger.warn('sep10-auth: bearer token exceeds maximum length', {
        ip: req.ip,
        path: req.path,
        length: token.length,
      });
      res.status(401).json({ error: 'unauthorized', reason: 'bearer token too large' });
      return;
    }

    const result = verifyChallenge(token, options);

    if (!result.valid) {
      logger.warn('sep10-auth: challenge verification failed', {
        reason: result.error,
        ip: req.ip,
        path: req.path,
      });
      res.status(401).json({ error: 'unauthorized', reason: result.error });
      return;
    }

    if (options.revocationStore) {
      let revoked: boolean;
      try {
        revoked = await options.revocationStore.isRevoked(result.address);
      } catch (error) {
        logger.error('sep10-auth: revocation store lookup failed', error);
        next(error);
        return;
      }

      if (revoked) {
        logger.warn('sep10-auth: address is revoked', { address: result.address });
        res.status(401).json({ error: 'unauthorized', reason: 'address revoked' });
        return;
      }
    }

    logger.debug('sep10-auth: request authenticated', { address: result.address, path: req.path });
    req.stellarAddress = result.address;
    next();
  };
}
