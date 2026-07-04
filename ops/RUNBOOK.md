# Ops runbook (week-1 stubs)

Everything here is an external dependency to surface early, not improvise live.

## 1. dot CLI workspace
- Install `dot` (polkadot-cli), run `dot init` in this directory so the repo
  carries an isolated `.polkadot/` config. Accounts watch-only or `--env`-backed
  ONLY — the CLI stores secrets unencrypted; the repo must never contain a
  mnemonic.

## 2. Contract deploy (Paseo Asset Hub Next, pallet-revive via PAPI — NO ETH RPC)

The Ethereum JSON-RPC shim is not used anywhere in this project. Forge is the
test harness only (EVM semantics); the deploy pipeline is:

1. Compile `contracts/src/*.sol` with **resolc** (the revive Solidity→PolkaVM
   compiler) to produce `.polkavm` bytecode + ABI. Record the resolc version
   in `spec/VERSIONS.md`.
2. Deploy via a `Revive.instantiate_with_code` extrinsic through polkadot-api
   (`wss://paseo-asset-hub-next-rpc.polkadot.io`). No deploy helper ships in
   `@parity/product-sdk-contracts` yet — reference implementation:
   task-rabbit's `packages/utils/src/deployer.ts`. Write ours as
   `ops/deploy-contracts.ts` at first deploy and pin what worked.
3. Validate on-chain semantics that forge cannot prove — especially
   `ecrecover` for `executeWithApproval` (spec decision 13.6) and event
   decoding through `ReviveApi` — before calling M1 done on-chain.
4. Interactions thereafter go through `@parity/product-sdk-contracts`:
   `createContractFromClient(client.raw.assetHub, paseo_asset_hub, addr, abi,
   { signerManager })` — `.query()` for reads (free ReviveApi dry-run),
   `.tx()` for writes.

Record deployed addresses + runtime specVersion in `spec/VERSIONS.md`.

## 3. Account mapping
Session + owner substrate accounts must be revive-mapped before first use:
`client.assetHub.tx.Revive.map_account()` (check first with the ink SDK's
`addressIsMapped`, or batch `map_account` + first call with
`Utility.batch_all`). The canonical H160 is
`(await api.apis.ReviveApi.address(ss58)).asHex()`.

## 4. Statement store
Daemon connects in **local mode** with a `StatementSignerWithKey`
(`{publicKey, sign}` over the sr25519 session key); studio connects in
**host mode** in-container. Statements are ≤ 512 bytes — receipts ride as
`mandate/receipt-ann/1` announcements (spec §1a), bodies go to Bulletin.

## 5. Bulletin authorization (§7.3)
Two consumers, one mechanism (storage is gated by an authorization **quota,
not balance**):

- **Daemon** (receipt bodies): pre-flight per account with
  `CloudStorageClient.checkAuthorization(address)` — `daemon/src/transports/
  bulletin.ts` now hard-fails on an unauthorized account.
  `estimateAuthorization(bytes)` sizes a payload; `authorizePreimage(hash,
  size)` lets pre-authorized content be stored fee-free via `sendUnsigned()`.
- **Studio publish**: the deploy tool's companion
  `polkadot-app-bootstrap --env paseo-next-v2 [--authorizer "<seed>"]` grants
  the upload pool (`BULLETIN_POOL_MNEMONIC`, `//deploy/0..N`) its quota; probe
  with the tool's `tools/check-bulletin-auth.mjs`. See ops/PUBLISH.md.

Who holds the authorizer seed on Paseo Next is the one external dependency —
record the actual grant route here once exercised. Retention is ~2 weeks —
renewal is a cron duty.

## 6. Weights hashing (open-pinned mode)
`ops/hash-weights.sh` (todo): blake2b-256 over the GGUF file(s);
`dot hash blake2b256 --file` is the manual cross-check.

## 7. Provider spend backstops
The chain caps on-chain spend; it cannot cap API bills. Set provider console
budgets (Anthropic/OpenAI) as the backstop for the daemon-local inference
budget.
