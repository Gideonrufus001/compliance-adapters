# SEP-10 Express example

A minimal Express app showing the full flow: `generateChallenge` on a
`/challenge` route, SEP-10 verification and JWT issuance on `/login`, then
`createJwtMiddleware` protecting `/protected`.

The app is built by `createApp()` in [`app.ts`](./app.ts) (app construction is
kept separate from `server.ts`'s `listen()` call so the routes can be tested
with supertest without binding a port). See
[`sep10-auth/test/express-app.example.test.ts`](../../test/express-app.example.test.ts)
for the roundtrip test that keeps this example honest.

## Run it

From the `sep10-auth` package directory:

```sh
npx ts-node examples/express-app/server.ts
```

This starts a server on `http://localhost:3000` and prints the demo server's
Stellar public key. The server keypair is generated fresh on each run (see
the comment in `server.ts`) — this is a demo, not a deployment pattern.

## Try the roundtrip

1. Request a challenge for a client address:

   ```sh
   curl "http://localhost:3000/challenge?address=<CLIENT_PUBLIC_KEY>"
   ```

   Returns `{ transaction, network_passphrase }`.

2. Sign `transaction` with the client's keypair (e.g. via
   `Transaction.addSignature` / `Keypair.sign`, or a wallet like
   [Freighter](https://www.freighter.app/)) to produce a signed XDR.

3. Exchange the signed XDR for a JWT at `/login`:

   ```sh
   curl -H "Authorization: Bearer <SIGNED_XDR>" http://localhost:3000/login
   ```

   Returns `{ token }` on success. Use that token on the protected route:

   ```sh
   curl -H "Authorization: Bearer <JWT>" http://localhost:3000/protected
   ```

   Returns `{ address }` — the authenticated Stellar account ID — on success.
