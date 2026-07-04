#!/usr/bin/env bash
# Publish Mandate Studio to the Bulletin chain, named on dotNS, opened in
# dotli (§9.8). See ops/PUBLISH.md for the full, source-checked procedure.
#
# WHAT DOTLI ACTUALLY EXPECTS (verified against dotli-community, 2026-07-04):
#   1. Pack studio/dist into a CAR (content-addressed archive) and store it on
#      the Bulletin chain → you get a CID.
#   2. Write that CID into dotNS so dotli can resolve <name>.dot → CID:
#        - modern path: the CID in the contenthash slot of the `app.<name>.dot`
#          subname, plus text-record manifests (root "manifest" on <name>.dot,
#          "executable" on app.<name>.dot) so dotli shows name/icon;
#        - legacy path: CID in the contenthash slot of <name>.dot directly.
#   3. dotli fetches the CAR via the Bulletin IPFS gateway / smoldot bitswap
#      and serves it through a Service Worker virtual FS. index.html is the
#      required entrypoint; relative asset paths (our vite base:"./") are
#      required; single-origin, no external fetches (the sandbox reports them).
#
# NOTE on tooling: `bulletin-deploy` is an EXTERNAL npm CLI that automates
# steps 1-2; it is NOT part of dotli-community and its flags are unverified
# here. `paseo-next-v2` is a dotli *runtime network name*, not a deploy-env
# id. Treat the bulletin-deploy invocation below as convenience; the DAG →
# Bulletin CID → dotNS record procedure above is the contract.
#
# Requirements:
#   - Node 22+; a wallet (MNEMONIC, env only) that OWNS <name>.dot
#     (register with @parity/dotns-cli; PoP level may be required per label)
#   - the wallet authorized to store on Bulletin (RUNBOOK §5)
set -euo pipefail

DOMAIN="${MANDATE_DOTNS_DOMAIN:?set MANDATE_DOTNS_DOMAIN, e.g. mandate00.dot}"
: "${MNEMONIC:?set MNEMONIC (env only — the wallet must own $DOMAIN)}"

cd "$(dirname "$0")/.."

echo "== build (relative paths, hash routing, self-contained, index.html entry) =="
npm run build -w @mandate/core -w @mandate/studio

# Not a dotli limit — the real ceiling is Bulletin tx/authorization sizing.
# Kept as a discipline: keep the CAR small so a single authorization covers it.
echo "== size discipline: dist should stay small (Bulletin tx sizing) =="
SIZE_KB=$(du -sk studio/dist | cut -f1)
echo "dist: ${SIZE_KB} KiB"
[ "$SIZE_KB" -le 16384 ] || { echo "FAIL: dist exceeds 16 MiB — trim"; exit 1; }
[ "$SIZE_KB" -le 12288 ] || echo "WARN: dist over 12 MiB"

echo "== pack → Bulletin → dotNS ($DOMAIN) =="
# Convenience automation. If bulletin-deploy is unavailable, do steps 1-2 by
# hand: pack dist/ to a CAR, store via @parity/product-sdk-cloud-storage on
# the Bulletin RPC, then set the dotNS contenthash + manifest records with
# @parity/dotns-cli (Registry/ContentResolver addresses in spec/VERSIONS.md).
bulletin-deploy ./studio/dist "$DOMAIN" --env paseo-next-v2 --js-merkle

echo
echo "Record the printed CID next to the release tag in spec/VERSIONS.md."
echo "Renewal: Bulletin testnet retention is ~2 weeks — re-run before expiry"
echo "(incremental) or wire the CI cron. The name persists; CIDs rotate."
