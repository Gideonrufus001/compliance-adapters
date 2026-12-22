---
'horizon-listener': minor
---

- `HorizonListener`: `onEvent` handlers now receive the `event_relay` span's tracing context as a second (optional) argument, so delivery spans nest under the relay span instead of starting a new root trace. Existing single-argument handlers keep working unchanged.
- `HttpWebhookSender` / `WebhookSender` / `EventForwarder`: `send(event, context?)` accepts that relay context and parents the `webhook` span (and its `traceparent` propagation) under it; a per-call context takes precedence over the constructor's `parentContext`. `MultiWebhookSender` fans the context out to every target, and `createForwarder`/`createWebhookForwarder` thread it from the listener to the sink.
