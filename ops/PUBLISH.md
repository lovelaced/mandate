# Publishing the studio to dotli — the real procedure

## As of December 2026 (supersedes the mnemonic steps below)

Checked on 12 December 2026 with `@parity/polkadot-app-deploy` 0.24.0 and the
Trinity nightly of the Polkadot app for Android (build 1100).

- **Use 0.24 or newer.** Older releases (0.13) pair with a protocol the
  current app no longer speaks.
- **Sign in with the phone, no mnemonic.** `polkadot-app-deploy login` prints a
  QR code; scan it with the Polkadot app (nightly), tap Link, then approve the
  Bulletin, statement-store and smart-contract allowances it asks for. The
  session is stored under `~/.polkadot-apps/`.
- **The name is `mandateapp.paseo`.** Names on `paseo-next-v2` end in `.paseo`,
  and 6 to 8 character names are closed to everyone, so `mandate.paseo` can't be
  registered. The mini app's name also fixes the phone's Mandate account
  (`//product//mandateapp.paseo/0`), so it doesn't change casually.
- **Who registers.** With a session, a shared testnet worker account registers
  the name and uploads, then hands the name to the signed-in phone account.
  That worker needs at least 16.1 PAS on Asset Hub Next to register; when it's
  low, pass `--mnemonic` with your own funded key instead.
- **Build with the hub address.** `VITE_MANDATE_HUB=<H160> npm run build -w @mandate/studio`
  so the published pages read the deployed contract.

```sh
cd <a folder with polkadot-app-deploy 0.24 installed>
npx polkadot-app-deploy login
npx polkadot-app-deploy <repo>/studio/dist mandateapp.paseo --js-merkle
```

Open it on the phone with `polkadotapp://mandateapp.paseo/`. Only nightly and
debug builds of the app open names that aren't built in.

### The chat worker (Mandate's room in Chats)

The worker is a separate bundle published on `worker.mandateapp.paseo`:

```sh
npm run build:worker -w @mandate/studio          # studio/dist-worker/worker.js, ASCII only
npx polkadot-app-deploy <repo>/studio/dist-worker worker.mandateapp.paseo --js-merkle --no-manifest
```

`studio/polkadot-app-deploy.config.mjs` describes the product (name, line,
icon) and its two executables, the page and the worker with `includes.chat`.
Deploying `studio/dist` with that config is meant to write the `manifest`
record on `mandateapp.paseo` and the `executable` record on the worker's name,
which is what gives Mandate's page "Proceed in chat" in the app.

That last step doesn't work yet for a name a phone owns: version 0.24 of the
deploy tool signs the manifest records with its default key, not the
signed-in session, and the name registry refuses it (`setResolver` reverts).
Until that's fixed, a nightly reaches the room through Settings → Debug menu →
Product bots → Add product: `mandateapp.paseo`, script URL
`https://worker.mandateapp.paseo/worker.js`. The worker then starts with the
app, opens the Mandate room, and keeps running while the app is alive.

## Earlier notes (July 2026)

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
- Inside a host, the app gets chain access through the host, not its own
  socket: `studio/src/lib/hub.ts` and `studio/src/lib/owner/session.ts` use
  `getHostProvider()` from `@parity/product-sdk-host` 0.37.
