---
'horizon-listener': patch
---

- `HttpWebhookSender`: constructing the sender with an empty (or whitespace-only) `signingSecret`, or a rotation array containing one, now throws instead of silently sending unsigned requests. Omit the option to send unsigned requests on purpose.
- `verifyWebhookSignature`: empty secrets are rejected rather than verifying signatures computed with the empty key.
