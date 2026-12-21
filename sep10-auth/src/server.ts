/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { Router, json, urlencoded, type Request, type Response, type NextFunction } from 'express';
import {
  introspectToken,
  isAuthorizedIntrospectionCaller,
  createMemoryRevocationStore,
  type TokenRevocationStore,
} from './jwt';

export interface IntrospectionRouterOptions {
  /** HMAC secret the SEP-10 tokens were signed with. */
  jwtSecret: string;
  /**
   * Shared secret resource servers must present (as `Authorization: Bearer <secret>`
   * or `X-Introspect-Secret`) to call the endpoint.
   */
  introspectionSecret: string;
  /** Revocation lookup; defaults to an in-memory store. */
  revocationStore?: TokenRevocationStore;
}

/**
 * Builds an Express router exposing `POST /introspect`, which lets resource
 * servers check whether a SEP-10 token is valid and not revoked. Responds with
 * `{ active, sub, exp, client_domain }` (RFC 7662 style); inactive tokens only
 * ever return `{ active: false }`. The router mounts its own form-urlencoded
 * and JSON body parsers, and returns `400` when the `token` parameter is missing.
 *
 * @example
 * ```ts
 * app.use(createIntrospectionRouter({
 *   jwtSecret: process.env.JWT_SECRET!,
 *   introspectionSecret: process.env.INTROSPECT_SECRET!,
 * }));
 * ```
 */
export function createIntrospectionRouter(options: IntrospectionRouterOptions): Router {
  if (!options.jwtSecret) {
    throw new Error('sep10-auth: createIntrospectionRouter requires a jwtSecret');
  }
  if (!options.introspectionSecret) {
    throw new Error('sep10-auth: createIntrospectionRouter requires an introspectionSecret');
  }
  const store = options.revocationStore ?? createMemoryRevocationStore();
  const router = Router();

  // RFC 7662 clients send application/x-www-form-urlencoded; accept JSON too.
  router.use('/introspect', urlencoded({ extended: false }), json());

  const requireIntrospectAuth = (req: Request, res: Response, next: NextFunction): void => {
    const header = req.header('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    const provided = match ? match[1] : req.header('x-introspect-secret');
    if (!isAuthorizedIntrospectionCaller(provided, options.introspectionSecret)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  };

  router.post('/introspect', requireIntrospectAuth, async (req: Request, res: Response) => {
    const body = req.body as { token?: unknown } | undefined;
    const token = typeof body?.token === 'string' ? body.token : '';
    if (!token) {
      res.status(400).json({ error: 'missing required "token" parameter' });
      return;
    }
    try {
      res.json(await introspectToken(token, options.jwtSecret, store));
    } catch {
      res.json({ active: false });
    }
  });

  return router;
}
