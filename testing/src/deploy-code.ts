/**
 * Deploy any PolkaVM contract to Asset Hub Next (or a local fork) from its
 * resolc artifact, with ABI-encoded constructor arguments: a payee contract
 * to test payments with call data against.
 *
 *   node testing/dist/deploy-code.js --code <file.polkavm> --ctor-types 'uint128[4]' \
 *     --ctor-args '[["2500000000000000000","5000000000000000000",...]]' \
 *     [--ws ws://localhost:8000 --suri //Alice --dev-seal]
 *
 * The signing key comes from --suri or MANDATE_DEPLOYER_SURI. Prints one JSON
 * object with the contract address on stdout.
 */
import { readFileSync } from "node:fs";
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import { encodeAbiParameters, parseAbiParameters, type Hex } from "viem";

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d;
};
const WS = flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io")!;
const SURI = flag("suri", process.env.MANDATE_DEPLOYER_SURI);
const CODE = flag("code");
const DEV_SEAL = args.includes("--dev-seal");
if (!SURI || !CODE) {
  console.error("deploy-code: needs --code <file.polkavm> and a key (--suri or MANDATE_DEPLOYER_SURI)");
  process.exit(2);
}
const log = (m: string) => console.error(`[deploy] ${m}`);

await cryptoWaitReady();
const deployer = new Keyring({ type: "sr25519" }).addFromUri(SURI);
const signer = getPolkadotSigner(deployer.publicKey, "Sr25519", (m) => deployer.sign(m));
const client = createClient(getWsProvider(WS));
const api = client.getUnsafeApi() as any;
const asHex = (v: any): Hex => (typeof v === "string" ? (v as Hex) : typeof v?.asHex === "function" ? v.asHex() : (("0x" + Buffer.from(v).toString("hex")) as Hex));

async function submit(call: any): Promise<any[]> {
  if (DEV_SEAL) {
    const signed = await call.sign(signer);
    await (client as any)._request("author_submitExtrinsic", ["0x" + Buffer.from(signed).toString("hex")]);
    await (client as any)._request("dev_newBlock", [{ count: 1 }]);
    const events = (await api.query.System.Events.getValue()) as any[];
    if (events.find((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed")) throw new Error("extrinsic failed on-chain");
    return events.map((e) => e.event);
  }
  const res = await call.signAndSubmit(signer);
  if (!res.ok) throw new Error(`extrinsic failed: ${JSON.stringify(res.dispatchError)}`);
  return res.events.map((e: any) => e.event ?? e);
}

try {
  await submit(api.tx.Revive.map_account());
  log("account mapped");
} catch {
  log("account already mapped");
}
const types = flag("ctor-types");
const ctor = types ? encodeAbiParameters(parseAbiParameters(types), JSON.parse(flag("ctor-args", "[]")!, (_k, v) => (typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : v))) : "0x";
const events = await submit(
  api.tx.Revive.instantiate_with_code({
    value: 0n,
    weight_limit: { ref_time: 800_000_000_000n, proof_size: 8_000_000n },
    storage_deposit_limit: 200_000_000_000_000n,
    code: new Uint8Array(readFileSync(CODE)),
    data: Uint8Array.from(Buffer.from(ctor.slice(2), "hex")),
    salt: undefined,
  }),
);
const inst = events.find((e: any) => e.type === "Revive" && e.value?.type === "Instantiated");
if (!inst) throw new Error(`no Instantiated event: ${JSON.stringify(events.map((e: any) => `${e.type}.${e.value?.type}`))}`);
const address = asHex(inst.value.value.contract);
log(`deployed at ${address}`);
console.log(JSON.stringify({ ok: true, ws: WS, address, deployer: deployer.address }));
client.destroy();
process.exit(0);
