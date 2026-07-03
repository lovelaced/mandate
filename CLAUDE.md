# Mandate — agent guidance

- `spec/` is the root of truth. When code and spec disagree, the code is wrong.
  Golden vectors in `spec/vectors/` were generated once with the dev-only
  //Alice key; never regenerate casually (sr25519 sigs are randomized —
  regeneration is a reviewed protocol event).
- All protocol numbers are JSON strings. Hash = blake2b-256, encode = RFC 8785
  JCS, sign = sr25519 over `blake2b256(JCS(body minus sig))`.
- Contracts: `cd contracts && forge test` (via-IR enabled in foundry.toml).
- TS: `npm run build && npm test` from the root (workspaces).
- Secrets: never in the repo, manifests, receipts, logs, or WAL. API keys via
  env only (`MANDATE_*`). CI must grep-guard `sk-ant-`, `sk-`, `Bearer `.
- Setup for Polkadot tooling: install the Claude Code plugin marketplaces
  `peetzweg/polkadot-cli` (dot-cli skill) and `paritytech/product-sdk`
  (product-sdk skills) before driving chain work agentically.
