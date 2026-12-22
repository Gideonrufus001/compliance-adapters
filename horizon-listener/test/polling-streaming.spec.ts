// Test specifications for HorizonListener polling vs streaming mode
// Issue #334: Add configurable polling vs streaming mode for horizon-listener
//
// This spec documents the test coverage for the polling and streaming mode feature:
//
// mode: 'poll' (default)
// - Sleeps pollIntervalMs between every poll regardless of whether events were returned
// - Suitable for most use cases with predictable, fixed-interval polling
// - Test: verifies sleep is called with pollIntervalMs after each poll
//
// mode: 'stream'
// - Polls again immediately when events are returned (no sleep)
// - Sleeps pollIntervalMs only during quiet periods (empty polls)
// - Reduces latency for high-activity contracts without hammering RPC when idle
// - Test: verifies sleep is skipped after active polls, called during quiet periods
// - Test: verifies consecutive quiet polls trigger sleep on each
//
// Implementation: horizon-listener/src/listener.ts
// Tests: horizon-listener/test/listener.test.ts (describe blocks: 'mode: poll' and 'mode: stream')
//
// Issue #1238: Distinguish a future startLedger from pruned history
//
// An out-of-range RPC response is not always a gap. The listener must tell apart:
//
// Future startLedger (startLedger above the network's latest ledger):
// - Typically a typo or a misconfigured value (e.g. a ledger number far ahead of the tip)
// - Must fail fast with a clear, dedicated error that names the requested ledger and the
//   network's latest ledger, so the misconfiguration is obvious
// - Must NOT be treated as a gap: onGap: 'skipToOldest' must never jump back to the
//   oldest ledger in this case, because that would replay the whole retention window
// - Detection: inspect the ledger range reported in the RPC error and compare the
//   requested startLedger against the latest ledger in that range
//
// Pruned history (cursor/startLedger older than the oldest ledger still retained):
// - The requested position is genuinely too old and no longer available
// - Reported as a cursor-out-of-range gap
// - onGap: 'skipToOldest' may jump to the oldest retained ledger; other onGap modes
//   behave as documented for gaps
// - Detection: the requested position is below the oldest ledger in the RPC error range
//
// Tests: horizon-listener/test/listener.test.ts (describe block: 'startLedger out of range')
// - Test: future startLedger raises the dedicated future-ledger error with a clear message
// - Test: future startLedger does not trigger onGap: 'skipToOldest' (no jump to oldest)
// - Test: pruned history still reports a gap and honors onGap: 'skipToOldest'