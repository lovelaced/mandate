# Local testnet: poke around before deploying

One command stands up a private copy of the **real** Paseo Asset Hub Next
runtime, deploys `MandateHub` + `TaskEscrow`, creates a mandate with
playground rules, and stays up so you can drive the whole stack. It uses
chopsticks, a tool that forks a live chain onto your machine, so you get real
pallet-revive, real semantics, and funded dev accounts.

```sh
npm run build          # once: build the workspaces
npm run build:pvm      # once: compile the contracts to PolkaVM
npm run local          # stand up the chain, deploy, set up, print a cheat-sheet
```

`npm run local` keeps the chain alive until you Ctrl-C. In a second terminal:

```sh
source ops/local.env   # loads MANDATE_WS / MANDATE_HUB / MANDATE_ID / …
```

`ops/local.env` also exports `MANDATE_SESSION_H160` (the //Bob session key,
already mapped), which is exactly what `mandated create` wants. Issue a *second* mandate against
the local chain to practice the real setup flow:

```sh
node daemon/dist/src/index.js create --hub $MANDATE_HUB --ws $MANDATE_WS --dev-seal \
    --session $MANDATE_SESSION_H160 --preset dca --brain local \
    --allow $MANDATE_SINK --fund 20000000000000 --record /tmp/m2
# → mandate #2 created. Its rulebook is signed, and the contract holds its fingerprint
```

Then poke around (each command talks to the local chain via
`--ws $MANDATE_WS --dev-seal`):

```sh
# the rules in plain words
node daemon/dist/src/index.js rules list

# is the mandate alive, and what may it do right now?
node daemon/dist/src/index.js status --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS --dev-seal

# run the agent: sends real on-chain payments, writes a verifiable record
node daemon/dist/src/index.js up --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS \
    --target $MANDATE_SINK --value 4000000000 --interval 1500 \
    --manifest studio/public/record/manifest.json \
    --record studio/public/record --wal /tmp/mandate-local-wal \
    --max-actions 5 --dev-seal

# the kill switches (owner)
node daemon/dist/src/index.js pause  --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS --dev-seal
node daemon/dist/src/index.js revoke --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS --yes --dev-seal
```

**Watch it in the studio.** The Audit page (and the landing hero) read the
record the agent writes to `studio/public/record/`:

```sh
npm run dev -w @mandate/studio     # open the printed URL → #/audit
```

**Verify the record yourself**, trusting nothing:

```sh
node watcher-cli/dist/index.js verify \
    --file studio/public/record/receipts.jsonl \
    --manifest studio/public/record/manifest.json
```

## Notes

- The chain is a **fork of the live runtime**, so pallet-revive `ecrecover`,
  the three spending bands, and all four kill paths behave exactly as they
  do on real Paseo (proven by `testing/dist/revive-e2e.js`, 10/10).
- `--dev-seal` makes chopsticks seal a block per transaction; reads are free
  `ReviveApi` dry-runs. State resets when you restart the chain; it's a
  scratch testnet that doesn't keep anything.
- Deploy addresses land in `ops/local.env` (git-ignored). Real Paseo uses the
  same deployer with a funded key (see `ops/RUNBOOK.md` §2).
- The same commands, minus `--dev-seal`, run against real Paseo Next v2. The
  full two-tool walkthrough (`dot` + `mandated`) is [`docs/GUIDE.md`](GUIDE.md).
