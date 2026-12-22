---
'horizon-listener': patch
---

- `HttpWebhookSender`: delivery error messages and the `webhook.url` span attribute now report only the URL origin and path, so credentials carried in the query string or userinfo never reach logs, traces or dead-letter entries. The full URL is still used for the request itself.
