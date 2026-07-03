# Testing pipeline

Five layers; each catches what the previous one structurally cannot. CI runs
L0–L2 on every push; L3 is gated on binary pinning; L4 is manual (needs a
paired phone).

| Layer | What runs | What only it can prove | Command |
|---|---|---|---|
| **L0** unit + vectors | core/daemon `node --test`; golden vectors on every implementation | protocol correctness: JCS, hashing, Merkle, chains, announcements, adversarial cases, WAL crash drills | `npm test` · `node watcher-cli/dist/index.js vectors` |
| **L1** forge | 42 contract tests + fuzz | contract *logic*: bands, caps, epoch rollover, kill paths, escrow, approval-signer rotation — fast inner loop | `cd contracts && forge test` |
| **L2** chopsticks e2e | fork of Paseo Asset Hub Next's **real runtime WASM**; deploy resolc-built PolkaVM blobs; exercise the mandate lifecycle over ReviveApi | pallet-revive semantics forge can't see: `instantiate_with_code`, account mapping, **ecrecover** (decision 13.6), weights/deposits, dry-run flags — the exact substrate-native path the daemon and studio use | `npm run e2e:revive:local` (starts chopsticks + runs) |
| **L3** zombienet | multi-node local network (relay + asset hub + People + Bulletin) | daemon transports end-to-end without testnet flakiness: statement gossip between nodes, Bulletin storage, allowance mechanics under our control (sudo) | `zombienet spawn testing/zombienet/network.toml` — **skeleton; see blockers in the toml** |
| **L4** live Paseo | `daemon/dist/src/live/roundtrip.js` | the real world: QR pairing, phone-approved allowances, actual endpoints/quotas | manual, phone in hand |

## Why chopsticks before zombienet

Chopsticks forks the *deployed* runtime — pallet-revive behaves exactly as it
will on Paseo, with zero binary management, in ~20 s, with dev accounts funded
by storage override and `mock-signature-host` removing key ceremony. That
covers the entire contracts plane. Zombienet's marginal value is the two
planes chopsticks can't fork (statement store is node-level, not runtime-level;
Bulletin is its own chain) — worth having, but it needs three pinned binaries
and is the only layer with real setup cost. We take the cheap 90% first.

## resolc build

```bash
npm run build:pvm            # contracts/out-pvm/*.polkavm + .abi (resolc 1.3.0)
```

PolkaVM artifacts are gitignored; CI rebuilds them. Record the resolc version
in `spec/VERSIONS.md` when it changes — bytecode hashes are release artifacts.

## What the L2 suite asserts today

1. resolc bytecode deploys via `Revive.instantiate_with_code`
2. `Revive.map_account` / `ReviveApi.address` mapping for owner + session key
3. `createMandate` + funding, `setAllowlist`
4. `canExecute` returns the right band (2/1/0) via free dry-runs
5. auto-band `execute` succeeds for the session key; above-cap reverts on-chain
6. **`ecrecover` works on pallet-revive**: `setApprovalSigner` with a secp256k1
   app key, EIP-191 digest signed off-chain, `executeWithApproval` succeeds
7. approval nonce is single-use (replay rejected)
8. pause blocks next block; revoke is terminal

## CI

`.github/workflows/ci.yml`: unit+vectors, forge, key-hygiene grep
(`sk-ant-`, `sk-`, `Bearer `), studio build + 16 MiB size gate, and the
chopsticks e2e (network-dependent job, allowed to be marked flaky/optional).
