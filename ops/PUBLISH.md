# Publishing the studio to dotli — the real procedure

Verified against dotli-community (`packages/{config,content,resolver,sandbox-checker,ui}`,
`apps/sandbox`) and **paritytech/polkadot-app-deploy** (README + DEPLOYMENT.md)
on 2026-07-04. `ops/publish-studio.sh` runs the canonical tool; this is the
contract it satisfies.

## The tool

`@parity/polkadot-app-deploy` (binary `polkadot-app-deploy`, alias `pad`;
`npm i -g` or `npx`), plus its companion `polkadot-app-bootstrap` for storage
authorization. Node ≥ 22.

```sh
polkadot-app-deploy ./studio/dist mandate00.dot --env paseo-next-v2 --js-merkle --publish
```

Flags that matter: `--env <id>` (default **`paseo-next-v2`** — it IS the deploy
env id, and matches dotli's runtime network name), `--mnemonic`/`MNEMONIC` (the
DotNS owner), `--js-merkle` (skip the IPFS Kubo binary), `--publish` (list the
domain in the on-chain Publisher registry), `--list-environments`, `--to`/
`transfer` (move name ownership), `--contract KEY=0x…` / `--environment-file`
(custom env), `--tag`. The tool takes "a built site (any framework, or plain
HTML)"; the format constraints below are dotli's, enforced when it serves.

## How dotli serves an app

1. The app is a **CAR archive** (content-addressed) stored on the **Bulletin
   chain**, addressed by a **CID**.
2. dotli resolves `<name>.dot` → CID through **dotNS**, fetches the CAR via
   the Bulletin **IPFS gateway** (or smoldot bitswap), and serves it through a
   **Service Worker virtual FS** on a single sandboxed origin.
3. `index.html` is the required entrypoint. The SW returns it for
   extension-less top-level navigations (so hash *or* history routing works;
   ours is hash). Every asset path must be **relative** (`vite base: "./"`).
   The app must be **single-origin** — no external fetches or sockets (the
   sandbox-checker reports them to a host debug panel).

## dotNS records to write

Modern path (dotli shows name + icon and uses the manifest resolver):

- On `<name>.dot`, text record **`manifest`**:
  `{"$v":1,"displayName":"Mandate","description":"…","icon":{"cid":"…","format":"png"}}`
- On `app.<name>.dot`, text record **`executable`**:
  `{"$v":1,"appVersion":[maj,min,patch],"kind":"app"}`, and the CAR **CID in
  that subname's contenthash slot**.

Legacy fallback: CID in the contenthash slot of `<name>.dot` directly.

Contract addresses + storage slots (Paseo Next v2) are pinned in
`spec/VERSIONS.md`. Register the name and set records with `@parity/dotns-cli`.

## Authoritative endpoints (Paseo Next v2)

All in `spec/VERSIONS.md`, copied from dotli-community `config/network.ts`:
Bulletin RPC `wss://paseo-bulletin-next-rpc.polkadot.io`, IPFS gateway
`https://paseo-bulletin-next-ipfs.polkadot.io`, dotNS Registry
`0xa1b2b939…`, ContentResolver `0x8A26480b…`.

## One-time setup (before the first deploy)

Per polkadot-app-deploy's DEPLOYMENT.md:

1. **Bulletin storage authorization.** Storage is gated by a **quota, not
   balance** — the upload pool (`//deploy/0..N`, from `BULLETIN_POOL_MNEMONIC`)
   needs no funds, just authorization. Grant it once:
   ```sh
   polkadot-app-bootstrap --env paseo-next-v2                 # check
   polkadot-app-bootstrap --env paseo-next-v2 --authorizer "<seed>"  # grant
   ```
   Diagnostics live in the tool's `tools/`: `check-bulletin-auth.mjs`,
   `probe-env-health.mjs`.
2. **Name registration** with the DotNS owner wallet (`MNEMONIC`). If the
   env's `POP_RULES` contract requires **Proof-of-Personhood** to register a
   base name, the registering account needs a PoP grant (testnet: open an
   issue on paritytech/dotns; `check-pop-status.mjs` probes it).
3. **Asset Hub balance** for the signing account (DotNS registration fees are
   separate from the Bulletin storage pool).

## Notes / gotchas

- `--env paseo-next-v2` is both the deploy env id AND dotli's runtime network
  name — they line up, so no divergence to manage.
- The 12/16 MiB budget in the script is **self-imposed discipline**, not a
  hard limit — the real ceiling is the Bulletin storage quota.
- Inside dotli, the app must get chain access through the **host bridge**, not
  its own socket. `studio/src/lib/hub.ts` suppresses its direct connection
  when `isInHost()`; the host-provider wiring lands once the
  `@parity/product-sdk-host` ↔ `@novasamatech/host-container` protocol version
  is confirmed (spec/VERSIONS.md, deferred item).
