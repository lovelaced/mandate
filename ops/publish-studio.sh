#!/usr/bin/env bash
# Publish Mandate Studio to the Bulletin chain behind a .dot name (§9.8).
#
# Canonical path: the `bulletin-deploy` CLI — merkleizes dist/ into a
# content-addressed DAG, uploads only changed chunks (incremental via the
# embedded .bulletin-deploy/manifest.json), and updates the DotNS content
# hash to the new root. Site resolves at https://<domain>.li (dotli).
#
# Requirements:
#   - Node 22+, `npm install -g bulletin-deploy`
#   - MNEMONIC env var for a wallet that OWNS the .dot domain
#     (register with `@parity/dotns-cli` first; never commit a mnemonic)
#   - target env: paseo-next-v2 (v1 endpoints retired 2026-05-20)
set -euo pipefail

DOMAIN="${MANDATE_DOTNS_DOMAIN:?set MANDATE_DOTNS_DOMAIN, e.g. mandate00.dot}"
: "${MNEMONIC:?set MNEMONIC (env only — the wallet must own $DOMAIN)}"

cd "$(dirname "$0")/.."

echo "== build (relative paths, hash routing, self-contained) =="
npm run build -w @mandate/studio

echo "== size physics: dist must be <= 16 MiB (§9.8) =="
SIZE_KB=$(du -sk studio/dist | cut -f1)
echo "dist: ${SIZE_KB} KiB"
if [ "$SIZE_KB" -gt 16384 ]; then echo "FAIL: dist exceeds 16 MiB"; exit 1; fi
if [ "$SIZE_KB" -gt 12288 ]; then echo "WARN: dist exceeds 12 MiB — trim before it fails"; fi

echo "== deploy to Bulletin + DotNS ($DOMAIN, env paseo-next-v2) =="
bulletin-deploy ./studio/dist "$DOMAIN" --env paseo-next-v2 --js-merkle

echo
echo "Record the printed CID next to the release tag in spec/VERSIONS.md."
echo "Renewal: testnet retention is ~2 weeks — re-run this script (incremental,"
echo "cheap) or wire the CI cron before expiry. The name persists; CIDs rotate."
