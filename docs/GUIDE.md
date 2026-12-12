# Set up an agent and actually do things with it

This is the hands-on guide: two command-line tools, one leash, and real payments
on Paseo Next v2, a Polkadot test network. By the end you'll have an agent that
can spend funds on a schedule, ask your phone before big ones, and leave a
receipt for every move, with the chain (not the vendor) enforcing the limits.

Two tools, one clean split:

| Tool | Does | You reach for it when… |
|---|---|---|
| **`dot`** ([polkadot-cli](https://paritytech.github.io/polkadot-cli/)) | **the chain**: keys, balances, transfers, mapping, storage, events, XCM, governance | you need to move or read *anything* on-chain that isn't the leash |
| **`mandated`** (this repo) | **the leash**: issue a mandate, set spending bands, run the agent, kill it, verify | you're bounding what the agent may do and producing its receipts |

`mandated` never reimplements chain plumbing. It calls one contract and writes
receipts. Everything else (funding, mapping, reading balances, watching events)
is `dot`. Learn the two and you can run, operate, and audit an agent end to end.

```bash
npm i -g polkadot-cli          # the `dot` binary
# `mandated` ships with this repo: `npm run build`, then `node daemon/dist/src/index.js`
#   (examples below write it as `mandated`; alias it or npm-link it)
```

---

## Part 1: Set up an agent (about 5 minutes)

### 1.1 Teach `dot` about the chain

The preconfigured `paseo-asset-hub` is the v1 Asset Hub. Mandate targets **Next
v2**, which is a separate endpoint. Add it once:

```bash
dot chain add paseo-asset-hub-next --rpc wss://paseo-asset-hub-next-rpc.polkadot.io
dot chain list                    # confirm it's there
```

### 1.2 Two keys: cold owner, hot session

The **owner** key holds authority: it issues the mandate, can pause or revoke it,
and is the only key that can unpause it or change the rules. Keep it offline. A
linked phone can approve or decline the agent's requests, pause and revoke without
it (`mandated phone invite`).
The **session** key is what the daemon signs the agent's actions with; it lives
on the machine that runs the agent and has *no* authority of its own. The
contract only lets it do what the mandate allows.

```bash
dot account create owner          # prints a mnemonic; back it up, this is the one that matters
dot account create session        # the daemon's key; disposable, rotate any time
```

The mandate binds the session key by its **pallet-revive H160** (the 20-byte
Ethereum-style address). `dot` gives it to you directly:

```bash
dot account inspect session --json
# { "publicKey": "0x…", "ss58": "5…", "h160": "0x41dc…1e01", "prefix": 42, … }

SESSION_H160=$(dot account inspect session --json | jq -r .h160)
```

### 1.3 Fund and map

Contract gas and the mandate's spendable balance come from **PAS on Asset Hub
Next** (a Bulletin storage allowance is a different thing and won't pay for
this). Get some from the faucet:

- <https://faucet.polkadot.io> → pick **Paseo**, target **Asset Hub Next**, paste
  the `owner` SS58 address (`dot account inspect owner`).

Then give the session key a little gas and map it into pallet-revive (a one-time
handshake every account needs before it can sign contract calls):

```bash
# a little gas so the session key can sign the agent's execute() calls
dot paseo-asset-hub-next.tx.Balances.transfer_keep_alive session 20000000000 --from owner

# map both keys into pallet-revive (safe to repeat; "already mapped" is fine)
dot paseo-asset-hub-next.tx.Revive.map_account --from owner
dot paseo-asset-hub-next.tx.Revive.map_account --from session

# sanity-check balances any time
dot paseo-asset-hub-next.query.System.Account owner
dot paseo-asset-hub-next.query.System.Account session
```

> Nervous about a command? Prefix the whole session with `DOT_DRY_RUN=1` and
> every `dot` extrinsic simulates instead of submitting. Add `--dry-run` to a
> single one for a fee estimate.

### 1.4 Bring a brain (not connected yet)

No AI model is connected yet: `mandated up` repeats one fixed payment, and
`--brain` and `--model-id` only label the rulebook. Once a model is connected,
its API key will live in an environment variable on your machine and nowhere
else, never in the manifest, the chain, a receipt, or a log.

```bash
# Anthropic
export MANDATE_ANTHROPIC_KEY=sk-ant-...

# …or any OpenAI-compatible endpoint (OpenAI, OpenRouter, vLLM, Ollama, llama.cpp)
export MANDATE_OPENAI_KEY=sk-...
export MANDATE_OPENAI_BASE_URL=https://api.openai.com/v1

# …or local pinned weights, the self-hosted option (outputs become re-checkable)
ops/hash-weights.sh ./models/llama-3.3-70b-q4_K_M.gguf   # hash goes in the manifest
```

The agent's public page labels it hosted or local. A hosted model's *actions*
are provable but its *words* aren't re-runnable; local pinned weights at
temperature 0 (randomness off) make even the words challengeable. Pick per
agent.

Point `mandated` at the owner and session keys (the mnemonics from 1.2):

```bash
export MANDATE_OWNER_SURI="<owner mnemonic>"
export MANDATE_SESSION_SURI="<session mnemonic>"
```

### 1.5 Issue the mandate

One command builds the agent's rulebook (its "constitution": model, system
prompt, policy), signs it with the owner key, binds its hash on-chain, and funds
the mandate's spendable pool:

```bash
HUB=0x…              # the deployed MandateHub (see spec/VERSIONS.md, or ops/local.env locally)

mandated create \
  --hub $HUB \
  --session $SESSION_H160 \
  --preset dca \                       # the leash; see `mandated rules list`
  --brain anthropic --model-id claude-sonnet-5 \
  --allow <venue-address> \            # who it may pay (repeatable)
  --fund 500000000000 \                # 50 PAS into the mandate's spendable pool
  --name my-dca-agent
# → mandate #7 created. Its rulebook is signed, and the contract holds its fingerprint (record/manifest.json)
#   "Your agent can spend up to 1.00 per payment on its own. …expires in 90 days."
#   That sentence is now enforced by the chain.
```

`--preset` picks the whole leash in a word (caps, approval band, epoch window,
expiry, heartbeat). See them all in plain language:

```bash
mandated rules list                    # pocket-money, dca, bill-pay, task-worker, sentinel
```

Want custom numbers instead of a preset? Change them any time, owner-signed:

```bash
mandated rules set --mandate 7 --auto 0.5 --ask-under 20 --daily 25
```

### 1.6 Run it

```bash
mandated up --hub $HUB --mandate 7 \
  --target <venue-address> --value 10000000000 \   # 1 PAS per buy
  --interval 86400000                              # once a day (ms)
```

The daemon loops: check the mandate is still live → ask the contract whether
this exact action is allowed → execute → write a signed, hash-chained receipt →
anchor a Merkle checkpoint every so often. Watch it print each payment and each
refusal. `--max-actions N` stops after N for a test run; omit it to run forever.

That's the whole setup. Everything below is variations on it.

---

## Part 2: Real things to do with it

Each recipe works the same way: pick the preset that fits, `create`, `up`. The
one-time chain prep (Part 1) is shared. `mandated playbook` prints these with
live command strings; here's the reasoning behind each.

### Dollar-cost-average buyer
Buys a fixed small amount on a schedule and *cannot* do otherwise: no bigger
buy, no different payee.
```bash
mandated create --hub $HUB --session $SESSION_H160 --preset dca --allow <venue> --fund 500000000000
mandated up     --hub $HUB --mandate <id> --target <venue> --value 10000000000 --interval 86400000
```

### Weekly allowance / payroll
Same person, same amount, every week, and each payment leaves a receipt both sides keep.
```bash
mandated create --hub $HUB --session $SESSION_H160 --preset bill-pay --allow <recipient> --fund 1000000000000
mandated up     --hub $HUB --mandate <id> --target <recipient> --value 200000000000 --interval 604800000
```

### Bill-pay with approvals
Small charges clear on their own; anything over the threshold waits for your
answer. Link your phone with `mandated phone invite --mandate <id>` and answer in
Mandate inside the Polkadot app (a nightly build for Android, for now), or with
`mandated approve` and `mandated decline` from the owner's computer. An approval
covers one numbered request, so it can't be reused for a different amount.
```bash
mandated create --hub $HUB --session $SESSION_H160 --preset bill-pay --allow <biller1> --allow <biller2> --fund 1000000000000
```

### Task worker (earns money)
Claims jobs whose pay is held in escrow, does the work, and gets paid against a
specific receipt, so the payment stays checkable against the work. `TaskEscrow` is deployed
alongside the hub. (Escrow claim/submit lands with the commerce milestone.)
```bash
mandated create --hub $HUB --session $SESSION_H160 --preset task-worker --fund 100000000000
```

### Notary
Files a fingerprint of any document into the receipt chain: proof it existed,
unchanged, at that moment, which anyone you send it to can verify. No crypto
knowledge required of the recipient.
```bash
mandated create --hub $HUB --session $SESSION_H160 --preset pocket-money
mandated note   --mandate <id> --file ./contract.pdf
```

### Status page / dead-man's switch
Checks in on a schedule; its public page reads alive/quiet at a glance. If the
machine dies, the silence is visible. If *you* go quiet, the missed heartbeat
pauses the agent automatically.
```bash
mandated create --hub $HUB --session $SESSION_H160 --preset sentinel
mandated up     --hub $HUB --mandate <id> --max-actions 0
```

---

## Part 3: Operate and inspect it

Two lenses on the same agent: `mandated` for the leash and the receipts, `dot`
for the raw chain underneath. Use both: the second is how you check the first
without trusting it.

### The kill switches (`mandated`, owner-signed)
```bash
mandated status    --hub $HUB --mandate 7    # alive? what may it do right now?
mandated pause     --hub $HUB --mandate 7    # reversible, effective next block
mandated unpause   --hub $HUB --mandate 7
mandated heartbeat --hub $HUB --mandate 7    # prove you're alive; feeds the dead-man's switch
mandated revoke    --hub $HUB --mandate 7 --yes   # permanent; unspent funds sweep back to you
```
`status` only reads, so it needs no key and anyone can check an agent's standing.

### The raw chain (`dot`, no trust required)
```bash
# the agent's balances moving in real time
dot paseo-asset-hub-next.query.System.Account session

# what pallet-revive exposes (the pallet's storage/calls/events/errors), then a specific event
dot inspect paseo-asset-hub-next.Revive
dot paseo-asset-hub-next.events.Revive

# fee/weight of any call before you sign it
dot paseo-asset-hub-next.tx.Balances.transfer_keep_alive <addr> 10000000000 --from owner --dry-run
```

### Verify the record (`watcher`, trust nothing)
The receipts stand on their own. You don't have to trust the daemon, this repo,
or any dashboard:
```bash
node watcher-cli/dist/index.js verify \
  --file record/receipts.jsonl --manifest record/manifest.json
# → {"ok":true,"receipts":N,"rulesChecked":["1-schema","2-signature","3-chain-integrity","8-manifest-consistency"]}
```
A tampered byte fails the signature rule; a suppressed receipt is a chain gap; a
receipt whose model doesn't match the signed manifest fails rule 8. Each is a
named failure, not a silent pass.

---

## Practice with zero risk first

The exact same commands run against a private fork of the real Paseo Next v2
runtime, with real pallet-revive, funded dev accounts, no faucet, and a fresh
start every time you restart it:

```bash
npm run local          # deploys the contracts, issues mandate #1, prints a cheat-sheet
source ops/local.env   # MANDATE_WS / MANDATE_HUB / MANDATE_SESSION_H160 / …
```

Then everything above works with `--ws $MANDATE_WS --dev-seal` added (dev-seal
seals a block per tx, since a local fork produces none on its own). For example,
issuing a second mandate against the local chain:

```bash
mandated create --hub $MANDATE_HUB --ws $MANDATE_WS --dev-seal \
  --session $MANDATE_SESSION_H160 --preset dca --allow $MANDATE_SINK --fund 20000000000000
```

Full local walkthrough: [`docs/LOCAL.md`](LOCAL.md).

---

## Reference

- **Presets and the sentence each enforces:** `mandated rules list`
- **Recipes with live command strings:** `mandated playbook [recipe]`
- **Everything for agents/scripts:** add `--json` to any `mandated` command;
  `--output json` (or `--json`) to any `dot` command
- **`dot` full manual:** <https://paritytech.github.io/polkadot-cli/>
- **Protocol truth:** [`spec/PROTOCOL.md`](../spec/PROTOCOL.md); deployed
  addresses in [`spec/VERSIONS.md`](../spec/VERSIONS.md)
- **What works and what doesn't yet:** [README](../README.md#what-works-and-what-doesnt-yet)
