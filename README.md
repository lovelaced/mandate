# Mandate

**Don't put the AI on the chain — put its leash on the chain.**

A sovereign AI agent architecture on Polkadot. The agent runs off-chain on
hardware the owner chooses; the chain holds *who it answers to*, *what it may
do* (caps, allowlists, expiry), *proof of what it did* (a signed, hash-chained
receipt stream anchored by Merkle checkpoints), and *how to kill it* (four
independent stop mechanisms).

Every claim ships with the command that verifies it:

```sh
npm install && npm run build
npm test                                  # core vectors + adversarial + daemon chaos drills
node watcher-cli/dist/index.js vectors    # golden protocol vectors
cd contracts && forge test                # 41 tests: bands, kill paths, escrow, fuzz
```

## Status

| Piece | State |
|---|---|
| `spec/` — schemas, PROTOCOL.md, golden vectors | ✅ committed, all implementations pass in CI |
| `packages/core` — JCS, blake2b-256, Merkle (duplicate-last), sr25519 receipts, verifier rules 1–3/7/8 | ✅ tested incl. adversarial cases |
| `contracts/` — `MandateHub` (three-band authorization, four kill paths, checkpoints, disputes) + `TaskEscrow` | ✅ 41 forge tests green (forge = test harness only; deploy is resolc → `Revive.instantiate_with_code` via polkadot-api — **no ETH RPC anywhere**) |
| `daemon/` — attestor + WAL (crash-safe), checkpointer | ✅ chaos drills green; pairing/transports next |
| `watcher-cli` — the counter-artifact | ✅ offline verify + vectors; live subscription pending SDK wiring |
| `studio/` — wizard, owner console, public glass box, transparency console | ✅ scaffold live; Hub reads via ReviveApi dry-runs when `VITE_MANDATE_HUB` is set |
| Paseo Next v2 deployment, Bulletin auth, statement announcements | ⏳ ops runbook in `ops/`; receipt-announcement design in `spec/PROTOCOL.md` §1a |

## Layout

`spec/` is the root of truth. Contracts, daemon, and watcher all implement it;
when they disagree, spec wins and the code is wrong. See
`spec/PROTOCOL.md` for the normative rules and the week-1 decisions record,
and `docs/THREAT_MODEL.md` for what is and is not covered — stated before
anyone asks.

## The four kill paths

1. `revoke(id)` — owner, terminal, sweeps funds home.
2. `pause(id)` — owner or guardian, reversible next block.
3. Heartbeat lapse — auto-pause inside `execute()` when the owner goes quiet.
4. `expiry` — every mandate dies on schedule unless renewed.

## Honesty labels

`open-pinned` (hashed local weights, temperature 0) keeps the re-execution
challenge story. `closed-api` (hosted models) is labeled exactly that:
actions verified, outputs not re-executable. Both get the full leash,
receipts, approvals, and checkpoints — the accountability layer is
provider-independent; only the challenge layer narrows.
