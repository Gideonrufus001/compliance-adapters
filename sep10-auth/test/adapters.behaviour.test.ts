/// <reference types="jest" />

import express from 'express';
import request from 'supertest';
import Fastify, { type FastifyRequest } from 'fastify';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import { generateChallenge } from '../src/challenge';
import { createSep10Middleware } from '../src/middleware';
import { sep10Plugin } from '../src/fastify';
import type { RevocationStore } from '../src/revocation';

const HOME_DOMAIN = 'example.com';
const serverKeypair = Keypair.random();
const baseOptions = {
  serverAccountId: serverKeypair.publicKey(),
  networkPassphrase: Networks.TESTNET,
  homeDomains: HOME_DOMAIN,
  webAuthDomain: HOME_DOMAIN,
};

function signedChallenge(client: Keypair): string {
  const challenge = generateChallenge(client.publicKey(), serverKeypair, {
    homeDomain: HOME_DOMAIN,
    webAuthDomain: HOME_DOMAIN,
    networkPassphrase: Networks.TESTNET,
  });
  const tx = new Transaction(challenge.transactionXDR, challenge.networkPassphrase);
  tx.sign(client);
  return tx.toXDR();
}

interface AdapterBehaviourOptions {
  getTokenHeader?: string;
  throwFromGetToken?: boolean;
  revocationStore?: RevocationStore;
}

interface AdapterResponse {
  status: number;
  headers: Record<string, any>;
  body: any;
}

interface AdapterHarness {
  name: string;
  create(options?: AdapterBehaviourOptions): Promise<{
    call(headers: Record<string, string>): Promise<AdapterResponse>;
  }>;
}

const expressHarness: AdapterHarness = {
  name: 'Express middleware',
  async create(options = {}) {
    const app = express();
    const middlewareOptions: any = {
      ...baseOptions,
      ...(options.revocationStore ? { revocationStore: options.revocationStore } : {}),
    };
    if (options.getTokenHeader) {
      const headerName = options.getTokenHeader;
      middlewareOptions.getToken = (req: express.Request) => req.header(headerName);
    }
    if (options.throwFromGetToken) {
      middlewareOptions.getToken = () => {
        throw new Error('boom');
      };
    }

    app.use(createSep10Middleware(middlewareOptions));
    app.get('/status', (req, res) => {
      res.json({
        address: req.stellarAddress,
        tokenId: req.stellarTokenId,
        clientDomain: req.stellarClientDomain,
      });
    });
    app.use(
      (
        _err: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(500).json({ error: 'internal' });
      },
    );

    return {
      async call(headers) {
        const res = await request(app).get('/status').set(headers);
        return { status: res.status, headers: res.headers, body: res.body };
      },
    };
  },
};

const fastifyHarness: AdapterHarness = {
  name: 'Fastify plugin',
  async create(options = {}) {
    const app = Fastify();
    const pluginOptions: any = {
      ...baseOptions,
      ...(options.revocationStore ? { revocationStore: options.revocationStore } : {}),
    };
    if (options.getTokenHeader) {
      const headerName = options.getTokenHeader;
      pluginOptions.getToken = (request: FastifyRequest) =>
        request.headers[headerName] as string | undefined;
    }
    if (options.throwFromGetToken) {
      pluginOptions.getToken = () => {
        throw new Error('boom');
      };
    }

    await app.register(sep10Plugin, pluginOptions);
    app.get('/status', async (req) => ({
      address: req.stellarAddress,
      tokenId: req.stellarTokenId,
      clientDomain: req.stellarClientDomain,
    }));
    app.setErrorHandler((_err, _req, reply) => {
      reply.code(500).send({ error: 'internal' });
    });

    return {
      async call(headers) {
        const res = await app.inject({ method: 'GET', url: '/status', headers });
        return { status: res.statusCode, headers: res.headers, body: res.json() };
      },
    };
  },
};

describe.each<AdapterHarness>([expressHarness, fastifyHarness])(
  '$name shared behaviour',
  (adapter) => {
    it('authenticates a signed challenge and exposes stellarAddress and stellarTokenId', async () => {
      const harness = await adapter.create();
      const client = Keypair.random();

      const res = await harness.call({ authorization: `Bearer ${signedChallenge(client)}` });

      expect(res.status).toBe(200);
      expect(res.body.address).toBe(client.publicKey());
      expect(res.body.tokenId).toEqual(expect.any(String));
      expect(res.body.tokenId).toHaveLength(64);
    });

    it('rejects a missing Authorization header with missing_token and RFC 6750 header', async () => {
      const harness = await adapter.create();

      const res = await harness.call({});

      expect(res.status).toBe(401);
      expect(res.body.code).toBe('missing_token');
      expect(res.headers['www-authenticate']).toBe(
        'Bearer realm="example.com", error="invalid_request"',
      );
    });

    it('rejects an invalid token with invalid_token', async () => {
      const harness = await adapter.create();

      const res = await harness.call({ authorization: 'Bearer not-a-real-xdr' });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe('invalid_token');
      expect(res.headers['www-authenticate']).toBe(
        'Bearer realm="example.com", error="invalid_token"',
      );
    });

    it('rejects a revoked address with token_revoked', async () => {
      const store: RevocationStore = {
        isRevoked: jest.fn().mockResolvedValue(true),
        revoke: jest.fn(),
        unrevoke: jest.fn(),
      };
      const harness = await adapter.create({ revocationStore: store });

      const res = await harness.call({
        authorization: `Bearer ${signedChallenge(Keypair.random())}`,
      });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe('token_revoked');
    });

    it('reads the token through getToken instead of the Authorization header', async () => {
      const harness = await adapter.create({ getTokenHeader: 'x-sep10-token' });
      const client = Keypair.random();

      const res = await harness.call({ 'x-sep10-token': signedChallenge(client) });

      expect(res.status).toBe(200);
      expect(res.body.address).toBe(client.publicKey());
    });

    it('rejects with missing_token when getToken returns no token', async () => {
      const harness = await adapter.create({ getTokenHeader: 'x-sep10-token' });

      const res = await harness.call({
        authorization: `Bearer ${signedChallenge(Keypair.random())}`,
      });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe('missing_token');
    });

    it('returns 500 when getToken throws', async () => {
      const harness = await adapter.create({ throwFromGetToken: true });

      const res = await harness.call({
        authorization: `Bearer ${signedChallenge(Keypair.random())}`,
      });

      expect(res.status).toBe(500);
    });
  },
);
