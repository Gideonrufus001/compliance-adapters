---
'horizon-listener': patch
---

- `HttpWebhookSender`: single-event and batched HTTP bodies now include a `schemaVersion` field matching the `X-Compliance-Schema-Version` header, aligning the webhook transport with the Kafka envelope and the documented payload schema. `schemas/v1.json` requires the field, and the sender's serialized output is validated against it in tests.
