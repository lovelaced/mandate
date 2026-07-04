# Publishing the studio to dotli — the real procedure

Verified against dotli-community (`packages/{config,content,resolver,sandbox-checker,ui}`,
`apps/sandbox`) on 2026-07-04. `ops/publish-studio.sh` automates the common
path; this is the contract it must satisfy.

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

## Doing it by hand (if `bulletin-deploy` is unavailable)

1. `npm run build -w @mandate/studio` → `studio/dist/` (index.html + relative assets).
2. Pack `dist/` into a CAR and store it via `@parity/product-sdk-cloud-storage`
   (`CloudStorageClient.create({environment:"paseo", signer})`,
   `.store(bytes)`; the storing account must be Bulletin-authorized, RUNBOOK §5).
   Record `result.cid`.
3. Set the dotNS records above with `@parity/dotns-cli`.
4. Open `<name>.dot` in dotli; the transparency console should show the app
   fetch and hash-verify its own CID (the §9.8 self-inspection beat).

## Notes / gotchas

- `paseo-next-v2` is a dotli **runtime network name** (chosen via `VITE_NETWORKS`
  / `?network=`), NOT a deploy-env id. `bulletin-deploy`'s `--env` is that
  tool's own concept, unverified against dotli-community.
- The 12/16 MiB budget in the script is **self-imposed discipline**, not a
  dotli limit — the real ceiling is Bulletin tx/authorization sizing.
- Inside dotli, the app must get chain access through the **host bridge**, not
  its own socket. `studio/src/lib/hub.ts` suppresses its direct connection
  when `isInHost()`; the host-provider wiring lands once the
  `@parity/product-sdk-host` ↔ `@novasamatech/host-container@0.8.9` protocol
  version is confirmed (see spec/VERSIONS.md, deferred item).
