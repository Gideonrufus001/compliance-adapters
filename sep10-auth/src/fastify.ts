/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import type { FastifyPluginAsync, FastifyReply, FastifyRequest, FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { noopLogger } from '@compliance-adapters/logger';
import {
  Sep10MiddlewareOptions,
  applyRevocationStore,
  assertSep10MiddlewareOptions,
  verifyRequestHeaders,
} from './middleware';
import { makeErrorBody, Sep10ErrorCode } from './errors';

declare module 'fastify' {
  interface FastifyRequest {
    stellarAddress?: string;
    /** Identifier (`jti`) of the verified token; use with `RevocationStore.revokeToken`. */
    stellarTokenId?: string;
    /** Wallet client domain from the verified challenge, when present. */
    stellarClientDomain?: string;
  }
  interface FastifyInstance {
    /** `preHandler` that authenticates a single route. See {@link Sep10FastifyOptions.global}. */
    sep10Authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export interface Sep10FastifyOptions extends Omit<Sep10MiddlewareOptions, 'getToken'> {
  /**
   * Custom token extractor, e.g. to read the token from a cookie or header
   * instead of `Authorization: Bearer`. Receives the Fastify request.
   */
  getToken?: (request: FastifyRequest) => string | undefined;
  /**
   * Authenticate every route in the scope the plugin is registered in, the
   * counterpart of `app.use(createSep10Middleware(...))` in Express. Set to
   * `false` to only decorate `fastify.sep10Authenticate` and attach it to
   * individual routes as a `preHandler`.
   * @default true
   * @example
   * ```ts
   * import Fastify from 'fastify';
   * import { sep10Plugin } from 'sep10-auth/fastify';
   *
   * const app = Fastify();
   * // Only decorate `sep10Authenticate`; protect routes individually.
   * await app.register(sep10Plugin, {
   *   serverAccountId: serverKeypair.publicKey(),
   *   homeDomains: 'example.com',
   *   webAuthDomain: 'example.com',
   *   global: false,
   * });
   * app.get('/status', { preHandler: app.sep10Authenticate }, async (request) => ({
   *   address: request.stellarAddress,
   * }));
   * ```
   */
  global?: boolean;
}

/**
 * Fastify plugin that authenticates requests with a signed SEP-10 challenge
 * sent as `Authorization: Bearer <base64-xdr>` and decorates
 * `request.stellarAddress` on success. It shares its authentication logic with
 * {@link createSep10Middleware}, so responses match the Express adapter,
 * including the RFC 6750 `WWW-Authenticate` header on `401`.
 *
 * @example
 * ```ts
 * import Fastify from 'fastify';
 * import { sep10Plugin } from 'sep10-auth/fastify';
 *
 * const app = Fastify();
 * await app.register(sep10Plugin, {
 *   serverAccountId: serverKeypair.publicKey(),
 *   homeDomains: 'example.com',
 *   webAuthDomain: 'example.com',
 * });
 * app.get('/status', async (request) => ({ address: request.stellarAddress }));
 * ```
 *
 * @example
 * ```ts
 * // Protect a single route instead of the whole scope.
 * import Fastify from 'fastify';
 * import { sep10Plugin } from 'sep10-auth/fastify';
 *
 * const app = Fastify();
 * await app.register(sep10Plugin, {
 *   serverAccountId: serverKeypair.publicKey(),
 *   homeDomains: 'example.com',
 *   webAuthDomain: 'example.com',
 *   global: false,
 * });
 * app.get('/me', { preHandler: app.sep10Authenticate }, async (request) => ({
 *   address: request.stellarAddress,
 * }));
 * ```
 */
export const sep10Plugin: FastifyPluginAsync<Sep10FastifyOptions> = fp(
  async (fastify: FastifyInstance, options: Sep10FastifyOptions) => {
    const logger = options.logger ?? noopLogger;
    const { getToken, ...coreOptions } = options;
    assertSep10MiddlewareOptions(coreOptions);

    fastify.decorateRequest('stellarAddress', undefined);
    fastify.decorateRequest('stellarTokenId', undefined);
    fastify.decorateRequest('stellarClientDomain', undefined);

    const authenticate = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      let result = getToken
        ? await verifyRequestHeaders(
            (() => {
              const token = getToken(request);
              return token ? { authorization: `Bearer ${token}` } : {};
            })(),
            coreOptions,
          )
        : await verifyRequestHeaders(request.headers, coreOptions);

      if (result.ok && coreOptions.revocationStore) {
        try {
          result = await applyRevocationStore(result, coreOptions);
        } catch (error) {
          logger.error('sep10-auth: revocation store lookup failed', error);
          throw error;
        }
      }

      if (!result.ok) {
        logger.warn(result.logMessage, {
          ...result.logContext,
          ip: request.ip,
          path: request.url,
        });

        // Map the internal reason to a Sep10ErrorCode
        let code: Sep10ErrorCode;
        let status = 401;
        let message = 'unauthorized';
        if (result.reason === 'account_load_failed') {
          code = 'account_load_failed';
          status = 503;
          message = 'account lookup unavailable';
        } else if (result.reason === 'address revoked' || result.reason === 'token revoked') {
          code = 'token_revoked';
        } else if (result.reason === 'bearer token too large') {
          code = 'token_too_large';
        } else if (result.reason === 'malformed bearer token') {
          code = 'malformed_token';
        } else if (result.error === 'invalid_request') {
          code = 'missing_token';
        } else {
          code = 'invalid_token';
        }

        const response = reply.code(status);
        if (status === 401) {
          response.header('WWW-Authenticate', result.wwwAuthenticate);
        }
        response.send(makeErrorBody(message, code, { reason: result.reason }));
        return;
      }

      logger.debug('sep10-auth: request authenticated', {
        address: result.address,
        path: request.url,
      });
      request.stellarAddress = result.address;
      request.stellarTokenId = result.jti;
      request.stellarClientDomain = result.clientDomain;
    };

    fastify.decorate('sep10Authenticate', authenticate);

    if (options.global !== false) {
      fastify.addHook('onRequest', authenticate);
    }
  },
  { name: 'sep10-auth', fastify: '>=4.0.0' },
);

/**
 * Default export of {@link sep10Plugin}, for `import sep10Plugin from 'sep10-auth/fastify'`.
 *
 * @example
 * ```ts
 * import Fastify from 'fastify';
 * import sep10Plugin from 'sep10-auth/fastify';
 *
 * const app = Fastify();
 * await app.register(sep10Plugin, {
 *   serverAccountId: serverKeypair.publicKey(),
 *   homeDomains: 'example.com',
 *   webAuthDomain: 'example.com',
 * });
 * ```
 */
export default sep10Plugin;
