# Ops runbook (week-1 stubs)

Everything here is an external dependency to surface early, not improvise live.

## 1. dot CLI workspace
- Install `dot` (polkadot-cli), run `dot init` in this directory so the repo
  carries an isolated `.polkadot/` config. Accounts watch-only or `--env`-backed
  ONLY — the CLI stores secrets unencrypted; the repo must never contain a
  mnemonic.

## 2. Contract deploy (Paseo Asset Hub, Revive ETH-RPC)
```sh
export PASEO_HUB_ETH_RPC=…         # from docs.polkadot.com smart-contracts guides
export MANDATE_DEPLOYER_KEY=…      # env only
cd ../contracts && forge script script/Deploy.s.sol \
  --rpc-url $PASEO_HUB_ETH_RPC --private-key $MANDATE_DEPLOYER_KEY --broadcast
```
Record the deployed addresses and the runtime `specVersion`
(`dot paseo-asset-hub.apis.Core.version --json`) in `spec/VERSIONS.md`.

## 3. Account mapping
Session + owner substrate accounts must be revive-mapped before first use
(`ensureAccountMapped()` in `@parity/product-sdk-tx`; cross-check with
`dot account inspect`'s H160 line).

## 4. Statement-store allowance
Before a daemon run: assert `hasStatementStoreAllowance()` for the session /
product account. Failure is a hard startup error. Document the actual
allowance-granting path here once exercised on Paseo (open decision §13.3).

## 5. Bulletin authorization (§7.3)
`authorizeAccount()` / `checkAuthorization()` / `estimateAuthorization()` for
(a) the owner account, (b) the daemon product account. If the testnet path
needs a privileged origin, document the actual route taken here. Retention is
~2 weeks — renewal is a cron duty, not a surprise.

## 6. Weights hashing (open-pinned mode)
`ops/hash-weights.sh` (todo): blake2b-256 over the GGUF file(s);
`dot hash blake2b256 --file` is the manual cross-check.

## 7. Provider spend backstops
The chain caps on-chain spend; it cannot cap API bills. Set provider console
budgets (Anthropic/OpenAI) as the backstop for the daemon-local inference
budget.
