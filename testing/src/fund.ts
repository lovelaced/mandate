/**
 * Send test PAS on Asset Hub Next from one key to another account.
 *
 *   node testing/dist/fund.js --from-suri <key> --to <ss58> --pas 20 [--ws <url>]
 *
 * Test funds only. Prints one JSON object on stdout.
 */
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d;
};
const WS = flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io")!;
const FROM = flag("from-suri");
const TO = flag("to");
const PAS = Number(flag("pas"));
if (!FROM || !TO || !(PAS > 0 && PAS <= 100)) {
  console.error("fund: needs --from-suri <key> --to <ss58> --pas <0..100>");
  process.exit(2);
}
await cryptoWaitReady();
const from = new Keyring({ type: "sr25519" }).addFromUri(FROM);
const signer = getPolkadotSigner(from.publicKey, "Sr25519", (m) => from.sign(m));
const client = createClient(getWsProvider(WS));
const api = client.getUnsafeApi() as any;
const planck = BigInt(Math.round(PAS * 1e4)) * 1_000_000n; // 10 decimals
const res = await api.tx.Balances.transfer_keep_alive({ dest: { type: "Id", value: TO }, value: planck }).signAndSubmit(signer);
if (!res.ok) throw new Error(`transfer failed: ${JSON.stringify(res.dispatchError)}`);
console.log(JSON.stringify({ ok: true, from: from.address, to: TO, pas: PAS, block: res.block?.number }));
client.destroy();
process.exit(0);
