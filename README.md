<div align="center">

# Mandate

*Put your AI agent on a leash you can prove — and cut — on Polkadot.*

[![tests](https://img.shields.io/badge/tests-20%20TS%20%2B%2041%20forge-brightgreen?style=flat-square)](#verify-everything-yourself)
[![network](https://img.shields.io/badge/network-Paseo%20Next%20v2-e6007a?style=flat-square)](spec/VERSIONS.md)
[![spec](https://img.shields.io/badge/spec-mandate%2F*%2F1-blue?style=flat-square)](spec/PROTOCOL.md)

<!-- TODO: hero GIF — glass box page verifying receipts live while the daemon acts (vhs or Kap, <5MB, ~12s) -->

</div>

Mandate lets you run an AI agent that can spend real funds — using your Anthropic key, your OpenAI account, or a model on your own hardware — while the chain, not the vendor, enforces what it can do. The AI never touches the chain directly. It holds no funds and no authority. Everything it does flows through an on-chain **mandate**: spending caps you set, a list of recipients you chose, an expiry date, and four independent ways to kill it. Every action it takes (and every action it *declines*) leaves a signed, hash-chained receipt that anyone can verify without trusting you, us, or the agent.

---

## Features

- **Your keys stay yours** — the agent's authority lives in a contract you own; revoke it from your phone and the daemon halts within a block
- **Ask-me-first spending bands** — "up to 0.5 DOT on its own, 0.5–20 DOT asks my phone, never more than 25 DOT a day" is enforced *in the contract*, not in a config file the agent could ignore
- **Bring any brain** — Anthropic API, any OpenAI-compatible endpoint, or pinned local weights; same leash, same receipts, honest labels for each
- **Receipts for everything** — each action is a signed receipt, hash-chained to the last, anchored to the chain by Merkle checkpoints; tampering, gaps, and withheld data are detected and named
- **A verifier you can read in one sitting** — the `watcher` CLI is ~200 lines; "don't trust the dashboard" is the product's own advice
- **No token, no custody, no ETH RPC** — commitments on-chain, data off-chain, all access substrate-native

## How you'll use it

> **Status:** the protocol layer, contracts, verifier, and studio scaffold are built and tested; the flows below marked ⏳ are the wiring that's left. See [What's left](#project-status) for the honest map.

### 1. Create an agent (Mandate Studio) ⏳

Open the studio (served from the Bulletin chain itself, at a `.dot` name in the dotli browser), connect with the Polkadot app, and walk the wizard:

1. **Pick what it does** — start from a template (DCA buyer, treasury sentinel, task worker); the full system prompt is always visible
2. **Choose the brain** — see [Bring your own model](#bring-your-own-model-anthropic-openai-or-local) below
3. **Set the leash** — one slider writes the three bands into the contract
4. **Publish the constitution** — your agent's manifest (model, system prompt, policy) goes to Bulletin; its hash is bound on-chain, so changing one byte orphans the binding
5. **Bring it to life:**

```bash
npx mandated up --mandate <id>
```

The daemon prints a QR, you scan it with the Polkadot app, and your agent's public page flips to "alive" on its first heartbeat.

### 2. Bring your own model (Anthropic, OpenAI, or local)

Your API key never appears in the manifest, on any chain, in receipts, or in logs — it enters through an env var and stays on your machine. CI greps every published artifact for key-shaped strings.

```bash
# Anthropic (claude.ai / console.anthropic.com key)
export MANDATE_ANTHROPIC_KEY=sk-ant-...

# OpenAI or any OpenAI-compatible endpoint (OpenRouter, vLLM, Ollama, llama.cpp server)
export MANDATE_OPENAI_KEY=sk-...
export MANDATE_OPENAI_BASE_URL=https://api.openai.com/v1   # or your own endpoint

# Local pinned weights (the sovereignty option)
ops/hash-weights.sh ./models/llama-3.3-70b-q4_K_M.gguf     # hash goes in the manifest
```

The choice is labeled honestly, in public, forever:

| Mode | What's verified | Badge on your agent's page |
|---|---|---|
| Hosted (Anthropic / OpenAI) | every action, approval, and spend | "hosted model — actions verified, outputs not re-executable" |
| Local pinned weights, temp 0 | all of the above **plus** outputs are re-execution-challengeable | "pinned open weights — challengeable" |

One thing the chain cannot do: cap your API bill. The daemon enforces a local per-epoch inference budget and halts (with a receipt saying why) when it's spent — set a provider-console budget as the backstop.

### 3. Control it from your phone

- An action in the approval band pushes to your phone: *"Your agent wants to send 12 DOT to hydration-lp — Approve / Deny."* Your signature authorizes that exact action, once; a replay or a changed amount is rejected by the contract.
- **Pause** (reversible, next block), **Revoke** (permanent, sweeps funds back to you), heartbeat lapse (auto-pause if you go quiet), and expiry are four independent kill paths. All four are demo-scripted.

### 4. Watch it — or audit someone else's agent

Every agent has a public page (no login) showing each receipt with one verification row per rule, live. And because dashboards can lie:

```bash
npx @mandate/watcher verify --agent 0x<their-agent-key>     # ⏳ live mode
node watcher-cli/dist/index.js verify --file receipts.jsonl # works today, offline
```

### 5. Drive it from the CLI

`mandated` handles the leash; `dot` (polkadot-cli) handles the chain. Setting
the rules is one command that prints the exact sentence it enforces:

```bash
mandated rules list                                  # every preset, in plain words
mandated rules preset bill-pay --mandate 1 --allow <recipient>
mandated status  --mandate 1                          # alive? what may it do?
mandated pause   --mandate 1                          # kill switches (owner)
mandated revoke  --mandate 1 --yes                    # permanent, funds home
mandated playbook                                     # recipes: dca, allowance, notary, …
```

Every command takes `--json` for scripts and AI agents.

## Run it locally in one command

Stand up a private copy of the real Paseo Asset Hub Next runtime (chopsticks
fork — real pallet-revive), deploy the contracts, and get a live mandate to
poke at with the CLI, the daemon, the studio, and the watcher:

```bash
npm install && npm run build && npm run build:pvm
npm run local            # deploys + prints a cheat-sheet; Ctrl-C to tear down
```

Full walkthrough in [`docs/LOCAL.md`](docs/LOCAL.md).

## Verify everything yourself

Nothing below requires trusting this repo's authors — that's the point.

```bash
npm install && npm run build

npm test                                  # protocol vectors, adversarial cases, crash drills
node watcher-cli/dist/index.js vectors    # golden vectors: JCS, hashes, chains, Merkle, announcements
cd contracts && forge test                # 48 tests: bands, kill paths, epoch caps, escrow, disputes, fuzz
```

Adversarial cases are first-class tests: a tampered byte fails the signature rule, a suppressed receipt is a chain gap, a hidden receipt body is named `DATA WITHHELD`, a replayed approval is consumed-nonce-rejected — each one is demonstrated *and* caught in CI.

## How it works

Three planes, each doing the one job it's shaped for:

| Plane | Where | Holds | Lifetime |
|---|---|---|---|
| **Authority** | `MandateHub` + `TaskEscrow` on Paseo Asset Hub (pallet-revive) | caps, allowlist, expiry, approvals, checkpoints, disputes, kill switch | permanent |
| **Liveness** | Statement store (People chain) | 407-byte signed receipt *announcements* — the hash chain travels here | TTL-bounded |
| **Content** | Bulletin chain | manifests, receipt bodies (batched), evidence bundles | ~2 weeks, renewable |

Permanence comes from Merkle checkpoints of the receipt stream posted on-chain every 32 receipts or 10 minutes. The raw stream can expire; the *commitments* cannot. An agent that announces a receipt but hides its body is caught: the announcement pins the hash forever.

All chain access is substrate-native via polkadot-api over WebSocket — there is no Ethereum RPC anywhere in this system. `spec/` is the root of truth; when code and spec disagree, the code is wrong.

## What this does NOT do (read before trusting it)

- It does **not** verify the semantic quality of any output, and hosted-model outputs are labeled *not re-executable* rather than pretended otherwise
- A compromised daemon host is **bounded, not prevented**: blast radius = remaining epoch cap + gas dust; rotate/revoke is the response
- The v1 dispute arbiter is owner-set (centralized, stated in the threat model); API spend limits are daemon-local, not chain-enforced

The full threat model, including everything uncovered, ships publicly in [`spec/PROTOCOL.md`](spec/PROTOCOL.md) and `docs/`.

## Project status

| Piece | State |
|---|---|
| `spec/` — schemas, protocol, golden vectors | ✅ all implementations pass them in CI |
| `packages/core` — canonicalization, hashing, Merkle, receipts, announcements, verifier | ✅ 15 tests incl. adversarial |
| `contracts/` — three-band `MandateHub`, `TaskEscrow` | ✅ 41 forge tests; on-chain deploy (resolc → PolkaVM) pending |
| `daemon/` — main loop, WAL, attestor, checkpointer, Hub client, transports | ✅ chaos drills green; DCA agent + kill drill run on-chain (chopsticks) |
| CLI — `up`, `rules` (presets), `status`, `pause`/`revoke`/`heartbeat`, `playbook` | ✅ owner commands verified live on-chain; all support `--json` |
| `watcher-cli` | ✅ offline verify + vectors + announcement/withholding checks |
| `studio/` — glass box, transparency console, wizard shell | ✅ scaffold; Hub reads wired; live feeds pending |
| Planner + provider adapters (Anthropic / OpenAI-compatible / local) | ⏳ next |
| Approvals push flow, escrow demo, dotNS deploy | ⏳ see [docs/ROADMAP.md](docs/ROADMAP.md) |

## Contributing

Start with [`spec/PROTOCOL.md`](spec/PROTOCOL.md) (the truth), then `CLAUDE.md` (build/test commands and hard rules — the repo contains zero secrets and CI enforces it). The golden vectors in `spec/vectors/` were generated once with a dev-only key; regenerating them is a protocol event, not a chore.

License: not yet chosen — do not vendor this code until one lands.
