/// <reference types="jest" />

import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { createIntrospectionRouter } from '../src/server';
import { issueToken } from '../src/jwt';

const JWT_SECRET = 'test-secret-that-is-at-least-32-bytes-long';
const INTROSPECTION_SECRET = 'introspection-secret-value';

function makeApp() {
  const app = express();
  // Deliberately no app-level body parser: the router installs its own.
  app.use(
    createIntrospectionRouter({
      jwtSecret: JWT_SECRET,
      introspectionSecret: INTROSPECTION_SECRET,
    }),
  );
  return app;
}

function activeToken(sub = Keypair.random().publicKey()): string {
  return issueToken(
    {
      sub,
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: 'token-jti',
    },
    JWT_SECRET,
  );
}

describe('createIntrospectionRouter body parsing', () => {
  it('parses an application/x-www-form-urlencoded token (RFC 7662)', async () => {
    const sub = Keypair.random().publicKey();
    const res = await request(makeApp())
      .post('/introspect')
      .set('Authorization', `Bearer ${INTROSPECTION_SECRET}`)
      .type('form')
      .send({ token: activeToken(sub) });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ active: true, sub, exp: expect.any(Number) }),
    );
  });

  it('still parses an application/json token', async () => {
    const sub = Keypair.random().publicKey();
    const res = await request(makeApp())
      .post('/introspect')
      .set('Authorization', `Bearer ${INTROSPECTION_SECRET}`)
      .send({ token: activeToken(sub) });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ active: true, sub, exp: expect.any(Number) }),
    );
  });

  it('returns 400 when the form-encoded token parameter is missing', async () => {
    const res = await request(makeApp())
      .post('/introspect')
      .set('Authorization', `Bearer ${INTROSPECTION_SECRET}`)
      .type('form')
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/token/);
  });

  it('returns 400 when the JSON token parameter is missing', async () => {
    const res = await request(makeApp())
      .post('/introspect')
      .set('Authorization', `Bearer ${INTROSPECTION_SECRET}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/token/);
  });
});
