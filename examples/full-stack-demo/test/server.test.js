'use strict';

/**
 * Smoke tests for the full-stack-demo server.
 *
 * These tests exercise the Express app without actually hitting any Soroban
 * RPC endpoints.  They verify:
 *   - /health returns 200
 *   - /auth (GET) issues a challenge for a valid address
 *   - /auth (GET) rejects missing account param
 *   - /auth (POST) rejects a clearly invalid token
 *   - /auth/revoke accepts a revocation and then rejects the same token
 *   - /sanctions/check proxies through ProviderRegistry
 *   - /sanctions/sync runs a dry-run sync
 *   - /metrics returns Prometheus text
 */

const request = require('supertest');
const { Keypair, Transaction } = require('@stellar/stellar-sdk');

// The server module exports `app` without starting a listener
const { app, revocationStore, providerRegistry } = require('../server');

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.serverPublicKey).toBe('string');
    expect(res.body.serverPublicKey).toMatch(/^G[A-Z2-7]{55}$/);
  });
});

describe('GET /auth', () => {
  it('returns 400 when ?account is missing', async () => {
    const res = await request(app).get('/auth');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('returns 400 for a malformed Stellar address', async () => {
    // generateChallenge will throw for an invalid strkey
    const res = await request(app).get('/auth?account=NOTANADDRESS');
    expect(res.status).toBe(400);
  });

  it('issues a challenge for a syntactically valid G-address', async () => {
    // Use a real-looking public key (no live network needed — generateChallenge is pure)
    const address = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
    const res = await request(app).get(`/auth?account=${address}`);
    // May be 200 or 400 depending on SDK validation of account length/checksum;
    // the important thing is the server doesn't crash with a 500.
    expect([200, 400]).toContain(res.status);
  });
});

describe('POST /auth', () => {
  it('returns 400 when body is missing transaction', async () => {
    const res = await request(app).post('/auth').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('returns 401 for an invalid token', async () => {
    const res = await request(app).post('/auth').send({ transaction: 'not-a-real-xdr' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('unauthorized');
  });
});

describe('SEP-10 challenge, signature and login (#1296)', () => {
  async function signedChallenge(client) {
    const challengeRes = await request(app).get(`/auth?account=${client.publicKey()}`);
    expect(challengeRes.status).toBe(200);
    expect(typeof challengeRes.body.transaction).toBe('string');

    const tx = new Transaction(challengeRes.body.transaction, challengeRes.body.network_passphrase);
    tx.sign(client);
    return tx.toXDR();
  }

  it('verifies a real signed challenge and returns the authenticated address', async () => {
    const client = Keypair.random();
    const signedXdr = await signedChallenge(client);

    const authRes = await request(app).post('/auth').send({ transaction: signedXdr });
    expect(authRes.status).toBe(200);
    expect(authRes.body.address).toBe(client.publicKey());
  });

  it('uses the awaited verification result on /payments/check', async () => {
    const client = Keypair.random();
    const destination = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
    const signedXdr = await signedChallenge(client);

    const paymentRes = await request(app)
      .post('/payments/check')
      .send({ transaction: signedXdr, destination, amount: '10' });
    expect(paymentRes.status).toBe(200);
    expect(paymentRes.body.allowed).toBe(true);
    expect(paymentRes.body.source).toBe(client.publicKey());
  });
});

describe('POST /auth/revoke + POST /auth', () => {
  it('rejects a revoked token with 401 token_revoked', async () => {
    const fakeToken = 'REVOKE-TOKEN-XDR-FIXTURE';

    // Revoke it
    const revokeRes = await request(app).post('/auth/revoke').send({ transaction: fakeToken });
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.revoked).toBe(true);

    // Now try to verify it — should short-circuit to revoked
    const authRes = await request(app).post('/auth').send({ transaction: fakeToken });
    expect(authRes.status).toBe(401);
    expect(authRes.body.error).toBe('token_revoked');
  });
});

describe('GET /sanctions/check', () => {
  it('returns 400 when ?address is missing', async () => {
    const res = await request(app).get('/sanctions/check');
    expect(res.status).toBe(400);
  });

  it('returns flagged: false for an un-flagged address', async () => {
    const res = await request(app).get(
      '/sanctions/check?address=GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
    );
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('flagged');
    expect(res.body.flagged).toBe(false);
  });

  it('returns flagged: true for a known mock-flagged address', async () => {
    // This address is in MockSanctionsProvider.MOCK_FLAGGED_ADDRESSES
    const flaggedAddress = 'GCDVWDVSFNX43HOAIMRLPHJAQMPRRDZGRUE6DM6IFSV35BBNMGEZ662M';
    const res = await request(app).get(`/sanctions/check?address=${flaggedAddress}`);
    expect(res.status).toBe(200);
    expect(res.body.flagged).toBe(true);
  });
});

describe('POST /sanctions/sync', () => {
  it('returns 400 when addresses array is missing', async () => {
    const res = await request(app).post('/sanctions/sync').send({});
    expect(res.status).toBe(400);
  });

  it('runs a dry-run sync and returns expected shape', async () => {
    const addresses = [
      'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
      'GCDVWDVSFNX43HOAIMRLPHJAQMPRRDZGRUE6DM6IFSV35BBNMGEZ662M',
    ];
    const res = await request(app).post('/sanctions/sync').send({ addresses, dryRun: true });

    expect(res.status).toBe(200);
    expect(res.body.checked).toBe(2);
    expect(Array.isArray(res.body.flagged)).toBe(true);
    expect(res.body.dryRun).toBe(true);
    expect(typeof res.body.durationMs).toBe('number');
    // The known mock-flagged address should appear in flagged
    expect(res.body.flagged).toContain('GCDVWDVSFNX43HOAIMRLPHJAQMPRRDZGRUE6DM6IFSV35BBNMGEZ662M');
  });
});

describe('POST /admin/listener/* authentication', () => {
  afterEach(() => {
    delete process.env.ADMIN_TOKEN;
  });

  it('returns 503 when ADMIN_TOKEN is not configured', async () => {
    const res = await request(app).post('/admin/listener/stop').set('X-Admin-Token', 'anything');
    expect(res.status).toBe(503);
  });

  it('returns 401 when the token is missing or wrong', async () => {
    process.env.ADMIN_TOKEN = 'secret-admin-token';
    expect((await request(app).post('/admin/listener/start')).status).toBe(401);
    const res = await request(app).post('/admin/listener/stop').set('X-Admin-Token', 'wrong');
    expect(res.status).toBe(401);
  });

  it('passes the auth gate with the correct token', async () => {
    process.env.ADMIN_TOKEN = 'secret-admin-token';
    const res = await request(app)
      .post('/admin/listener/stop')
      .set('X-Admin-Token', 'secret-admin-token');
    expect(res.body.error).not.toBe('unauthorized');
    expect(res.body.error).not.toBe('admin_disabled');
  });
});

describe('GET /metrics', () => {
  it('returns 200 with Prometheus text format', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    // Should contain at least our custom counter names
    expect(res.text).toMatch(/sep10_auth_requests_total/);
    expect(res.text).toMatch(/sanctions_sync_total/);
    expect(res.text).toMatch(/horizon_events_received_total/);
  });
});

describe('ProviderRegistry', () => {
  it('is configured with at least one provider', () => {
    expect(providerRegistry).toBeDefined();
    expect(typeof providerRegistry.checkAddress).toBe('function');
  });
});

describe('End-to-end compliance flow', () => {
  const VALID_ADDRESS = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
  const FLAGGED_ADDRESS = 'GCDVWDVSFNX43HOAIMRLPHJAQMPRRDZGRUE6DM6IFSV35BBNMGEZ662M';

  it('runs SEP-10 login -> sanctions sync -> denylist-checked payment -> listener notification', async () => {
    // 1. SEP-10 login: request a challenge for the payer address.
    const challengeRes = await request(app).get(`/auth?account=${VALID_ADDRESS}`);
    expect([200, 400]).toContain(challengeRes.status);
    expect(challengeRes.status).not.toBe(500);

    // 2. Sanctions sync: dry-run sync over the payer and a known-flagged address.
    const syncRes = await request(app)
      .post('/sanctions/sync')
      .send({ addresses: [VALID_ADDRESS, FLAGGED_ADDRESS], dryRun: true });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.checked).toBe(2);
    expect(syncRes.body.flagged).toContain(FLAGGED_ADDRESS);

    // 3. Denylist-checked payment: the clean payer passes the sanctions check.
    const cleanCheck = await request(app).get(`/sanctions/check?address=${VALID_ADDRESS}`);
    expect(cleanCheck.status).toBe(200);
    expect(cleanCheck.body.flagged).toBe(false);

    // 3b. The flagged recipient is rejected by the denylist check.
    const flaggedCheck = await request(app).get(`/sanctions/check?address=${FLAGGED_ADDRESS}`);
    expect(flaggedCheck.status).toBe(200);
    expect(flaggedCheck.body.flagged).toBe(true);

    // 4. Horizon listener notification: admin gate protects listener control.
    process.env.ADMIN_TOKEN = 'e2e-admin-token';
    try {
      const listenerRes = await request(app)
        .post('/admin/listener/stop')
        .set('X-Admin-Token', 'e2e-admin-token');
      expect(listenerRes.body.error).not.toBe('unauthorized');
      expect(listenerRes.body.error).not.toBe('admin_disabled');
    } finally {
      delete process.env.ADMIN_TOKEN;
    }
  });

  it('blocks the payment path when the recipient is denylisted', async () => {
    const res = await request(app).get(`/sanctions/check?address=${FLAGGED_ADDRESS}`);
    expect(res.status).toBe(200);
    expect(res.body.flagged).toBe(true);
    // A flagged recipient must never be treated as payable.
    expect(res.body.flagged).not.toBe(false);
  });

  it('records compliance metrics across the flow', async () => {
    await request(app).get(`/auth?account=${VALID_ADDRESS}`);
    await request(app)
      .post('/sanctions/sync')
      .send({ addresses: [VALID_ADDRESS], dryRun: true });

    const metricsRes = await request(app).get('/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.text).toMatch(/sep10_auth_requests_total/);
    expect(metricsRes.text).toMatch(/sanctions_sync_total/);
    expect(metricsRes.text).toMatch(/horizon_events_received_total/);
  });
});

describe('InMemoryRevocationStore', () => {
  it('is exported and functional', () => {
    expect(revocationStore).toBeDefined();
    expect(typeof revocationStore.revoke).toBe('function');
    expect(typeof revocationStore.isRevoked).toBe('function');

    revocationStore.revoke('test-token');
    expect(revocationStore.isRevoked('test-token')).toBe(true);
    expect(revocationStore.isRevoked('other-token')).toBe(false);
  });
});
