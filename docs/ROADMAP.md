# Roadmap — what's built, what's left

Updated 2026-07-03. Milestone numbers refer to the implementation plan (§10).

## Built and verified

| Layer | What exists | Proof |
|---|---|---|
| Protocol spec | `spec/PROTOCOL.md` (normative), 4 JSON schemas, golden vectors (JCS/hash/chain/Merkle/manifest/announcements), decisions record incl. the 512-byte statement finding and the no-ETH-RPC transport mapping | `watcher vectors` |
| Core library | JCS (RFC 8785), blake2b-256, duplicate-last Merkle, sr25519 sign/verify, receipt + announcement builders, watcher rules 1–3/7/8 | 15 tests incl. adversarial |
| Contracts | `MandateHub` (3 bands in-contract, single-use ECDSA approvals, epoch caps + rollover, 4 kill paths, monotonic checkpoints, bond/challenge/dispute), `TaskEscrow` (claim-via-mandate, receipt-bound payout, dispute) | 41 forge tests + fuzz |
| Daemon core | fsync'd WAL (seq from log), attestor (announce-before-finality, verbatim replay), checkpointer cadence, statement transport (local mode), Bulletin batch writer | 5 chaos-drill tests |
| Watcher | vectors + offline verify + verify-ann with DATA WITHHELD detection | smoke-tested both directions |
| Studio | scaffold: hash routing, 3-way host detection (dotli tier), glass box with live client-side rule rows, transparency console drawer, wizard/console shells, lazy Hub client (ReviveApi dry-runs) | builds 596 KB public / 6.7 MB with chain client |
| Live round-trip | `daemon/dist/src/live/roundtrip.js` — QR pairing, phone-approved allowances, statement publish/subscribe, Bulletin store+verify | dry-run to QR verified; **awaiting a phone-in-hand run** |

## Left to build

### M1-on-chain — deploy + first live agent loop
1. **Run the live round-trip** (blocked on operator with the Polkadot app): record statement acceptance, Bulletin CID, and the actual allowance mechanics in RUNBOOK §4–5 + VERSIONS.md.
2. **resolc pipeline**: compile `MandateHub`/`TaskEscrow` to PolkaVM, write `ops/deploy-contracts.ts` (`Revive.instantiate_with_code` via PAPI), record addresses + specVersion.
3. **On-chain semantics validation**: `ecrecover` for `executeWithApproval` on pallet-revive (spec decision 13.6), event decoding via ReviveApi, `canExecute` dry-run from the daemon.
4. **Daemon main loop**: policy gate (mandate mirror + `canExecute` + dry-run) → executor (`.tx()` product-account signing) → attestor. Watchdog: subscribe mandate state, halt-on-revoke within a block.
5. **Kill-path demo**: all four stop mechanisms on camera.

### M2 — constitution
6. Manifest build/sign in the daemon; Bulletin upload + `manifestHash` bound in `createMandate`; startup refusal on hash mismatch (negative test on camera).
7. Weights hashing (`ops/hash-weights.sh`) for local-pinned mode.

### M3 — glass box goes live + the brain
8. **Planner + inference providers**: built in December 2026 for Claude: `mandated chat` (daemon/src/chat.ts) with one tool list (daemon/src/planner/tools.ts) and two brains, the Anthropic Messages API and the Claude Code CLI under the owner's login over a loopback MCP endpoint; the rulebook must name the model that runs (decision 13.10). Left: `openai-compatible` and `local-pinned` (weights-hash assertion at startup) brains, a daemon-local inference budget with a halt receipt, and chatting from the phone (the polkadot-chat-agents contact couldn't register on paseo-next-v2; its fix is upstream PR #18).
9. **Approvals round-trip**: built in December 2026 through the contract instead of statements (spec §6, decision 13.9): the agent opens a numbered request; the owner's phone answers from Mandate inside the Polkadot app or from a paired computer (`phone-cli/`), or the owner key answers with `mandated approve`. Also built: Mandate's room in the app's Chats (studio/src/worker), whose background worker polls the linked mandates, posts a card with Approve and Decline, and raises a notification. Left: publishing its manifest records so the app offers "Proceed in chat" (deploy tool 0.24 signs them with its default key, not the phone's session), and approvals in the store build of the app once it opens mini apps and chat workers.
10. **Studio live feeds**: statement subscription (host mode) for announcements, Bulletin body fetch + join by hash, checkpoint-inclusion rendering (rule 7 pending→pass), mandate panel off Hub events; agent index from chain instead of fixture.
11. **watcher-cli live mode** (`--agent 0x…`): subscribe announcements, fetch bodies, run all rules; the stranger-runs-it acceptance test.
12. Adversarial drills recorded (suppress/tamper/crash/replay/wrong-tx).

### M4 — agent commerce
13. Negotiation messages (`mandate/negotiation/1`, 512-byte-aware), second owner/personhood, escrow flow zero-keystroke demo, dispute drill.
14. Personhood aliases: resolve provisioning on Paseo People (decision 13.1); key-mode downgrade already renders.

### M5 — strangers ship agents
15. Wizard end-to-end (templates, band slider writing `setCaps`, manifest publish, `createMandate`, env-file download with canary key test in CI).
16. `npx mandated up` packaging; `npx @mandate/watcher` publish.
17. Studio published to Bulletin via `ops/publish-studio.sh` (`@parity/polkadot-app-deploy`, env `paseo-next-v2`), dotNS name registered, renewal cron, reproducible-build check, self-inspection demo beat.
18. The 15-minute two-strangers test, recorded.

### Cross-cutting debts
- **Daemon Hub client → product-sdk-contracts** (SDK audit finding): `daemon/src/executor/hub.ts` hand-rolls encode/dry-run/decode/gas-sizing that `createContractFromClient` (`.query()`/`.tx()`) now does — the studio already uses it. Migrating deletes ~100 lines and gets free revert decoding; blocker is the `--dev-seal` chopsticks path (manual `author_submitExtrinsic`+`dev_newBlock`) that `.tx()` won't do, so keep a thin dev shim.
- **Host-provider wiring for the studio inside dotli**: `hub.ts` now suppresses its own socket when `isInHost()`; the host-routed provider + account/signing bridge lands once `@parity/product-sdk-host` is confirmed to speak `@novasamatech/host-container@0.8.9`'s protocol (dotli audit finding c3).
- **dotNS manifest records**: publishing must set the root `manifest` + `executable` text records (ops/PUBLISH.md), not just the contenthash — otherwise dotli lacks name/icon.
- CI pipeline (vectors on all impls, key-grep guard, dist size gate).
- WAL encryption at rest (xchacha) + salt store; currently plaintext.
- Statement TTL/quota handling + `MAX_USER_TOTAL` budgeting for announcement volume.
- Bulletin retention renewal job for receipt batches (bodies expire ~2 weeks; checkpoints keep them accountable, but availability is a service).
- Naming/trademark pass (decision 13.5). The license is settled: AGPL-3.0-or-later, contracts MIT.
- Threat model doc (`docs/THREAT_MODEL.md`) publishing §12 verbatim.

## Known risks / open questions
- **Allowance mechanics on Paseo Next** — who grants statement-store/Bulletin allowances and their quotas; the live round-trip answers this empirically.
- **ecrecover on pallet-revive** — if unavailable, the approval scheme falls back to a precompile decision (`mandate/approval/2`).
- **Statement announcement volume** vs per-account quotas — may need channel last-write-wins for heartbeats and announcements only for consequential actions.
- **SDK churn** — everything pinned in `spec/VERSIONS.md`; upgrades are deliberate PRs that re-run vectors.
