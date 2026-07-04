#!/usr/bin/env bash
# Publish Mandate Studio to the Bulletin chain, named on dotNS, opened in
# dotli (§9.8). Canonical tool: @parity/polkadot-app-deploy (binary `pad`),
# from github.com/paritytech/polkadot-app-deploy. See ops/PUBLISH.md.
#
# The tool packs dist/ (any framework, or plain HTML) into a content-addressed
# DAG, stores it on the Bulletin chain, and points the .dot name at the CID via
# dotNS. dotli then fetches it through the IPFS gateway and serves it from a
# Service Worker virtual FS at https://<name>.dot.li — which is why the build
# must be self-contained with relative paths and an index.html entry (dotli's
# constraints, enforced at serve time; see ops/PUBLISH.md).
#
# Two mnemonics, both env-only, never committed:
#   MNEMONIC              — the DotNS owner (the wallet that owns <name>.dot)
#   BULLETIN_POOL_MNEMONIC — the storage upload pool (//deploy/0..N). Storage is
#                            gated by an authorization QUOTA, not balance.
# One-time storage authorization (companion tool, see RUNBOOK §5):
#   polkadot-app-bootstrap --env paseo-next-v2
set -euo pipefail

DOMAIN="${MANDATE_DOTNS_DOMAIN:?set MANDATE_DOTNS_DOMAIN, e.g. mandate00.dot}"
: "${MNEMONIC:?set MNEMONIC (env only — the DotNS wallet that owns $DOMAIN)}"
: "${BULLETIN_POOL_MNEMONIC:?set BULLETIN_POOL_MNEMONIC (env only — the storage pool)}"
ENV_ID="${MANDATE_DEPLOY_ENV:-paseo-next-v2}"

cd "$(dirname "$0")/.."

echo "== build (relative paths, hash routing, self-contained, index.html entry) =="
npm run build -w @mandate/core -w @mandate/studio

# Not a dotli/deploy-tool limit — the real ceiling is the Bulletin storage
# quota. Kept as discipline so one authorization pool covers a release.
echo "== size discipline (Bulletin storage quota) =="
SIZE_KB=$(du -sk studio/dist | cut -f1)
echo "dist: ${SIZE_KB} KiB"
[ "$SIZE_KB" -le 16384 ] || { echo "FAIL: dist exceeds 16 MiB — trim"; exit 1; }
[ "$SIZE_KB" -le 12288 ] || echo "WARN: dist over 12 MiB"

echo "== deploy: pack -> Bulletin -> dotNS ($DOMAIN, env $ENV_ID) =="
# --js-merkle avoids needing an IPFS Kubo binary; --publish lists the domain
# in the on-chain Publisher registry for discoverability. Drop --publish for a
# private release.
npx --yes @parity/polkadot-app-deploy ./studio/dist "$DOMAIN" \
  --env "$ENV_ID" --js-merkle --publish

echo
echo "Record the printed CID next to the release tag in spec/VERSIONS.md."
echo "Renewal: Bulletin testnet retention is ~2 weeks — re-run before expiry."
echo "The name persists; CIDs rotate."
