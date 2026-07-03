#!/usr/bin/env node
/**
 * mandated — the agent daemon.
 *
 * Implemented: attestor + WAL (crash-safe receipt stream), checkpointer.
 * Pending (SDK integration milestone): QR pairing (§8.1), planner/providers
 * (§8.2), policy gate chain calls (§8.3), executor (§8.4), watchdog (§8.6),
 * approvals round-trip (§8.7). Startup refuses until those assertions exist —
 * on principle, the leash exists before the brain does.
 */
console.error(
  "mandated: transports not wired yet — protocol core (attestor/WAL/checkpointer) " +
    "is implemented and tested; run `npm test` or `watcher vectors`. " +
    "Pairing + statement-store integration is the next milestone (see spec/PROTOCOL.md §5 open decisions)."
);
process.exit(1);
