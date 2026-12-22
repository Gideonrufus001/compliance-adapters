---
'sep10-auth': minor
---

- `verifyChallenge` now returns `memo` in `VerifyResult`; the router issues JWTs with the SEP-10 subject `G...:memo` for shared accounts, passes the subject/memo to custom `issueToken` implementations, and the Express/Fastify adapters expose `stellarMemo` on authenticated requests.
- `GET /auth` now maps `MemoWithMuxedAccountError` to HTTP 400 with the stable `memo_with_muxed_account` code instead of a 500, and the OpenAPI 3.1 description documents the error and the CORS preflight.
- `createSep10Router` accepts `clockSkewToleranceSec` and forwards it to `verifyChallenge`.
- `createSep10Router` accepts an optional `cors` setting that handles `OPTIONS /auth` preflights and sets CORS headers; the `cors` package remains a supported alternative.
- Also repairs build/test regressions on `main`: export `TokenClaims`/`IntrospectionResult`, import `Keypair` in `verify`, validate `jwtSecret` in the router, generate unique default `jti` values, apply the configured timeout to the client's challenge request, and include verification failure reasons in 401 details/logs.
