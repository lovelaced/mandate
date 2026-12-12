# Mandate

Mandate puts an AI agent's spending limits in a smart contract on Polkadot, instead of in a prompt it might ignore. The agent's budget stays in the contract, which pays only the addresses you listed, only up to the caps you set, and only until you stop it. Everything the agent does or declines goes into a signed record that anyone can check.

**This is an early prototype.** It runs end to end on Paseo Asset Hub Next, a Polkadot test network that runs contracts, and on a local copy of it. Nothing runs with real money, the AI agent runs Claude and you talk to it in a terminal (not yet from your phone), and the contracts are unaudited. Details: [what works and what doesn't yet](#what-works-and-what-doesnt-yet).

- **Set limits the agent can't change.** A cap per payment, a cap per day or week, an expiry date, and a list of allowed addresses live in the contract, which checks them before any payment moves.
- **Ask it in plain words.** "Pay Sam 2 PAS for the concert ticket": the agent pays through the contract, so it can't go past your limits, and it has no way to approve its own requests.
- **Approve the bigger payments yourself.** A payment above the automatic cap waits for your answer, from Mandate inside the Polkadot app on your phone or from your computer, and goes ahead only if you approve it.
- **Stop it whenever you like.** Pausing is reversible. Revoking is permanent and sends the unspent budget back to you. Both work from your phone too.
- **Get a receipt for everything.** Each payment, refusal, and stop becomes a signed receipt that carries the hash of the one before, so the record can't be edited quietly.
- **Check the record yourself.** The `watcher` command re-checks a record offline and names the first receipt that was changed, removed, or held back.

## Run it on your machine

You need Node 22 or newer and an internet connection.

```bash
git clone https://github.com/lovelaced/mandate && cd mandate
npm install && npm run build && npm run build:pvm
npm run local
```

`npm run local` starts a private copy of that test network, deploys the contracts to it, and creates mandate #1 with a budget and one allowed address. It stays up until you press Ctrl-C:

```
══ local testnet ready ══

  chain   ws://localhost:8000   (chopsticks fork of Paseo Asset Hub Next)
  hub     0x5801b439a678d9d3a68b8019da6a4abfa507de11
  mandate #1  ·  owner //Alice  ·  session //Bob
```

The first run fetches two tools through npx, the resolc contract compiler and the Chopsticks chain forker, which take about 360 MB on disk. Each start also reads chain state from the network's public endpoint. It sends no transactions there.

In a second terminal, load the addresses the setup wrote and ask how mandate #1 is doing:

```bash
source ops/local.env
mandated() { node daemon/dist/src/index.js "$@" --hub $MANDATE_HUB --ws $MANDATE_WS --dev-seal; }
watcher()  { node watcher-cli/dist/index.js "$@"; }
mandated status --mandate 1
```

```
mandate #1 is live: the agent may act inside its rules
  holds        30.00 PAS
  on its own   up to 0.50 PAS per payment, to allowed addresses
  asks you     from 0.50 PAS up to 20.00 PAS
  per day      0.00 PAS spent of 25.00 PAS, 25.00 PAS left until 09:12 UTC on December 13, 2026
  ends         January 11, 2027
```

Amounts are in PAS, the test network's coin: `--value 0.5` is half a PAS.

The two functions are shorthand for this page: `mandated` is the command line for the agent and its owner, with the three options every local command needs, and `watcher` is the record checker.

## Let the agent pay, then stop it

<img src="assets/screenshots/agent-run-and-revoke.gif" alt="A terminal split in two. Above, the agent sends three payments to its allowed address. Below, the owner revokes the mandate, the contract refuses the fourth payment, and the agent halts. The watcher then reports that all 9 receipts verify." width="820">

Above, the agent pays its one allowed address. Below, the owner revokes the mandate: the contract refuses the payment in flight, the agent halts, and the watcher confirms the record it left. Waits for new blocks are shortened in the recording. The real run takes about 40 seconds.

```bash
# terminal A, the agent: pays the allowed address until something stops it
mandated up --mandate 1 --target $MANDATE_SINK \
  --manifest studio/public/record/manifest.json \
  --record studio/public/record --wal /tmp/mandate-local-wal

# terminal B, the owner: stop it, then check the record it left
mandated revoke --mandate 1 --yes
watcher verify --file studio/public/record/receipts.jsonl \
  --manifest studio/public/record/manifest.json
```

Each terminal needs the three setup lines from the section above. Ctrl-C in the agent's terminal also ends the run cleanly: the agent writes a closing receipt and a last fingerprint before it exits.

`mandated help` lists the other commands: `create` issues a mandate from a preset such as `dca`, `rules` changes its limits, and `pause` and `unpause` stop and restart it. Every command prints JSON when you add `--json`, so a script or an AI assistant can drive it: one object per command, and for `up` one object per event, one per line.

## Talk to your agent

`mandated up` above is a script that repeats one payment. `mandated chat` is the AI: you write to it, and it checks the mandate, reads its own record, and pays people you named, all through the same contract. A mandate for it names Claude in its rulebook, and a contacts file gives addresses names:

```bash
mandated create --session $MANDATE_SESSION_H160 --preset pocket-money --fund 20 \
  --brain anthropic --model-id claude-opus-5-5 --allow $MANDATE_SINK --record /tmp/ai-record
echo "{\"Sam\": \"$MANDATE_SINK\"}" > contacts.json
mandated chat --mandate 2 --manifest /tmp/ai-record/manifest.json \
  --record /tmp/ai-record --wal /tmp/ai-private --contacts contacts.json
```

From a run on the test network:

```
you: please pay Sam 0.4 PAS for the coffee this morning
agent: I paid Sam 0.40 PAS for this morning's coffee. It's receipt #1. You have 9.60 PAS left for this period.
you: and pay Sam 2 PAS for the concert ticket
agent: I haven't paid this one yet. 2 PAS is more than I can send by myself, so I've sent it to you as request #1 for Sam's concert ticket. [...]
```

When you approve on your phone, the agent pays and tells you. It has tools to check status, read its record, list contacts, and pay, and none to approve, unpause, change limits, or revoke; asked to, it tells you where you do those. It pays at most 3 times per message you send.

Two ways to run the model. `--brain claude-code` uses the `claude` command under your own Claude Code login, with its built-in tools off and none of your settings or CLAUDE.md files loaded. `--brain api` uses the Anthropic API with a key in `MANDATE_ANTHROPIC_KEY` or `ANTHROPIC_API_KEY`, and chat picks it when one is set. Either way the model is `claude-opus-5-5` unless you pass `--model`, and chat refuses to start if the rulebook names a different one, so the receipts never claim the wrong model. Give it `--guardian-suri` with a pause-only key (set with `create --guardian`) and "stop" pauses the mandate on-chain.

To chat from your phone instead of a terminal, put the agent behind a [polkadot-chat-agents](https://github.com/shawntabrizi/polkadot-chat-agents) bot. It shows up as a contact in the Polkadot app's Chats, and only accounts on its allowlist reach the agent:

```bash
pca create mandatebot --network paseo --brain bridge --owner <your app username or address>
mandated chat --mandate 2 --manifest /tmp/ai-record/manifest.json \
  --record /tmp/ai-record --wal /tmp/ai-private --via contact --bot mandatebot --pca <your pca checkout>
```

Registering a bot on the Paseo test network needs fixes that are still in review ([polkadot-chat-agents#21](https://github.com/shawntabrizi/polkadot-chat-agents/pull/21)), so use that branch until they're merged.

## Approve from your phone

Payments between the automatic cap and the approval cap wait for you. The agent asks, the contract numbers the request, and nothing moves until you or your phone answers. A request stays open for 10 minutes (`--approval-wait` changes that, up to an hour); if nobody answers, or you decline, the agent records a refusal and moves on. Once you approve, the agent has 10 minutes to pay. Only one request is open at a time.

On the local network a test key stands in for your phone, because a real phone can't reach a chain running on your computer:

```bash
mandated phone invite --mandate 1 --json    # prints a one-time code
mandated phone accept --invite <code>       # //Charlie accepts it, standing in for a phone

# terminal A: the agent asks to pay 3, above mandate #1's automatic cap of 0.5
mandated up --mandate 1 --target $MANDATE_SINK --value 3 \
  --manifest studio/public/record/manifest.json \
  --record studio/public/record --wal /tmp/mandate-local-wal

# terminal B: see the request and answer it, as the phone or as the owner
mandated requests --mandate 1
mandated approve --mandate 1 --suri //Charlie   # or: mandated decline …
```

With a real phone, on the test network itself: `mandated phone invite` prints a QR code. Scan it with your phone's camera, Mandate opens inside the Polkadot app, and one tap links the phone. From then on, Mandate on your phone shows the agent's request in plain words, with Approve and Decline, and buttons to pause or revoke the agent. The phone can't change the limits, unpause the agent, or link another phone; those stay with the owner key. If you'd rather answer at a keyboard, [`phone-cli/`](phone-cli/mandate-phone.mjs) pairs a computer with your phone and has the phone sign each answer.

Requests also come to a **Mandate** room in the app's Chats, as a card with Approve and Decline, and the app shows a notification (it asks once for permission). A tap sends the same answer from your phone, and the card follows it to "Paid." or "Declined. Nothing was paid." The room runs while the Polkadot app is running. For now a nightly adds it through Settings → Debug menu → Product bots, with the steps in [`ops/PUBLISH.md`](ops/PUBLISH.md): the deploy tool can't yet publish the record that would add it for everyone.

<a href="assets/video/phone-approvals.mp4"><img src="assets/screenshots/phone-approval.png" alt="Left, the Mandate screen inside the Polkadot app on a phone: mandate #4 is running, and the agent wants to pay 1.00 PAS to 0x3b69…8c45, with Approve and Decline buttons above Pause the agent and Revoke for good. Right, the agent's terminal, whose last line asks the owner to approve that payment." width="820"></a>

A real run on Paseo Asset Hub Next: the agent asks to pay 1 PAS three times, and the phone approves the first (the agent pays), declines the second, and pauses the agent during the third (the agent stops). [Watch the 85-second video](assets/video/phone-approvals.mp4); waits for new blocks are sped up and marked on screen. The contract there is at `0xd997cf28c337d5fe88cd73c0ad5af3b2632012d3`, and the phone screens are published as the mini app `mandateapp.paseo`. Test PAS for it has to be on Asset Hub Next (parachain 1500); the public faucet sends to the regular Paseo Asset Hub by default.

## How the limits are enforced

```
  you, with the owner key               the agent, with a session key
  create · fund · set limits            asks to pay, one request at a time
  pause · revoke                        files a fingerprint of its receipts
           │                                          │
           ▼                                          ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │ MandateHub contract                                               │
  │ holds the budget and checks every request against the mandate:    │
  │ is the address on the list, is the amount under the caps, is the  │
  │ mandate still live                                                │
  └─────────────────────────────────┬─────────────────────────────────┘
                                    │ pays, or refuses
                                    ▼
                                recipient

  agent ───► record on disk: a signed receipt per payment, refusal, or stop
                ▲
  watcher ──────┘ re-checks every receipt with nothing but the files
```

A **mandate** is one agent's entry in the contract: a budget, limits, and two keys. The **owner key** is yours, and only it can change the limits or unpause. If you name a guardian address when you create the mandate, it can pause the agent and nothing else. Up to four **linked phones** can approve or decline the agent's requests, pause, and revoke. The **session key** lives with the agent. It holds none of the budget, only enough for transaction fees, and can do two things: ask the contract to pay, and file a fingerprint of its receipts.

A payment goes through when the address is on the list, the amount is under the per-payment cap, the period's cap has room, and the budget covers it. Anything else is refused, and so is every request once the mandate is paused, revoked, or expired, or you have missed a check-in you asked for. A stolen session key gets no further: each period it can spend what is left under the cap, to listed addresses, until you revoke.

The agent signs a **receipt** for each payment, refusal, and stop, and each one carries the hash of the one before: change a byte and the signature fails, remove a receipt and the chain breaks. Every 32 receipts or 10 minutes, and whenever it stops, the agent stores a fingerprint of the batch (a Merkle root) in the contract. The **rulebook** is a file the owner signs that names the agent's model, prompt, and policy. The contract stores its hash, and the watcher checks that every receipt names the same model.

## See a record in the browser

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/audit-record-dark.png">
  <img src="assets/screenshots/audit-record-light.png" alt="The studio's Audit page listing a record as plain sentences: three payments of 0.40 to the allowed address, each confirmed on-chain, then a fourth that did not go through because the owner's kill switch stopped it. The first payment's evidence is open, showing four passed checks, and the total reads 1.20 PAS." width="700">
</picture>

The studio is a web app in this repo. Its Audit page runs the watcher's checks in your browser on a record you open, and lists each receipt as a sentence. This is the record from the run above: three payments of 0.40 that landed, then the fourth, which the contract refused once the owner revoked.

To open your own record, run `npm run dev -w @mandate/studio` and add this to the address it prints:

```
#/audit?src=record/receipts.jsonl&manifest=record/manifest.json
```

A hosted copy is at [jet.tf/mandate](https://jet.tf/mandate/). Its Registry page shows a built-in sample agent, not live ones.

## Documentation

| Page | Who it's for |
| :--- | :----------- |
| [Local testnet](docs/LOCAL.md) | Going further with the local setup: a second mandate, pausing, the studio |
| [Guide](docs/GUIDE.md) | Running an agent on the public test network with `dot`, a Polkadot command-line tool. It describes the intended flow, and parts of it aren't built yet |
| [Protocol](spec/PROTOCOL.md) | Implementers: receipt and checkpoint formats, signing, the rules a watcher applies |
| [Testing](docs/TESTING.md) | Contributors: the test layers and what each proves |
| [Roadmap](docs/ROADMAP.md) | What comes next, by milestone |
| [Runbook](ops/RUNBOOK.md) | Operators: deploying the contracts |
| [Pointillé Press](docs/PRESS.md) | This branch: an agent that buys prints from a shop on the test network |

## What works and what doesn't yet

Working today on the local copy of the network and the test network: creating and funding a mandate, both caps, the allowed list, pause and revoke, an AI agent you talk to, in a terminal or the Polkadot app's Chats, that pays within the limits, asking for approval and answering from a linked phone (in Mandate or the Mandate room) or the owner key, receipts with their fingerprints in the contract, and offline checking of a record. The contract tests also cover expiry, the check-in timer, owner-signed payments, and an escrow contract for paid tasks.

Not there yet:

- The contracts run on the Paseo test network only, at the address above, and nothing has been deployed where money is real.
- The agent runs on your own computer, with your own Claude login or API key. Chatting from the Polkadot app goes through a polkadot-chat-agents bot, which needs the fixes in [#21](https://github.com/shawntabrizi/polkadot-chat-agents/pull/21) to register on the test network.
- Only Claude runs. With `--brain openai` or `local`, `create` still writes a rulebook, but nothing runs that model.
- Approving from your phone needs a nightly build of the Polkadot app for Android. The store app can't open Mandate or pair with a computer yet, and the iPhone app hasn't been tried.
- The Mandate room notices a request only while the Polkadot app is running, and only nightly builds can add it, through the debug menu. Otherwise you see a request when Mandate is open, or with `mandated requests`.
- Records stay on the agent's disk. Publishing them to Polkadot's statement store and Bulletin chain is written but not connected to `mandated up`.
- The watcher doesn't read the chain. It checks signatures, the hash chain, and the rulebook, not whether a payment or a fingerprint is in the contract.

Nothing here has had a security audit.

## Contributing

[The protocol spec](spec/PROTOCOL.md) is the source of truth: when the code and the spec disagree, the code is wrong. The test vectors in `spec/vectors/` are part of the protocol, so regenerating them is a protocol change. Keep secrets out of the repo, rulebooks, receipts, and logs.

```bash
npm test                                  # protocol vectors, tampering cases, crash recovery
node watcher-cli/dist/index.js vectors    # the watcher against the same vectors
(cd contracts && forge test)              # the contract's rules; needs Foundry
npm run e2e:revive                        # contracts on the local chain; needs `npm run local`
```

## License

[AGPL-3.0-or-later](LICENSE), except the contracts in [`contracts/`](contracts/LICENSE), which are MIT so other contracts can build on them.

The studio bundles the [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) typeface, under the SIL Open Font License; its license text is in [`licenses/`](licenses/OFL_bricolage.txt).
