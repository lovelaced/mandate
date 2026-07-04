/**
 * Deploy MandateHub + TaskEscrow to Paseo Asset Hub Next (pallet-revive,
 * PolkaVM) — the real deployer. Substrate-native via polkadot-api; NO ETH RPC.
 * Same instantiate_with_code path proven by the chopsticks e2e, but with
 * signAndSubmit for live nodes (the daemon's --dev-seal manual-block path is
 * available with --dev-seal for verifying against a chopsticks fork first).
 *
 *   # verify against a fresh chopsticks fork (npm run chopsticks):
 *   node testing/dist/deploy-contracts.js --ws ws://localhost:8000 --suri //Alice --dev-seal
 *
 *   # real Paseo (the operator supplies a funded, mappable key via env):
 *   MANDATE_DEPLOYER_SURI="<mnemonic>" node testing/dist/deploy-contracts.js
 *
 * Prereq: resolc artifacts built — `npm run build:pvm` (contracts/out-pvm/*).
 * The deployer account needs PAS on Asset Hub Next for gas + storage deposit.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createClient, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import { encodeAbiParameters, type Hex } from "viem";

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const WS = flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io")!;
const SURI = flag("suri", process.env.MANDATE_DEPLOYER_SURI ?? process.env.MNEMONIC);
const DEV_SEAL = args.includes("--dev-seal");
const ARBITER_ARG = flag("arbiter"); // H160; defaults to the deployer's mapped address
const GAS = { ref_time: 800_000_000_000n, proof_size: 8_000_000n };
const DEPOSIT = 200_000_000_000_000n;

if (!SURI) {
  console.error("deploy: no signing key — set MANDATE_DEPLOYER_SURI (mnemonic) or pass --suri <key>");
  process.exit(2);
}

await cryptoWaitReady();
const deployer = new Keyring({ type: "sr25519" }).addFromUri(SURI);
const signer = getPolkadotSigner(deployer.publicKey, "Sr25519", (m) => deployer.sign(m));
const client = createClient(getWsProvider(WS));
const api = client.getUnsafeApi() as any;
const asHex = (v: any): Hex =>
  typeof v === "string" ? (v as Hex) : typeof v?.asHex === "function" ? v.asHex() : (("0x" + Buffer.from(v).toString("hex")) as Hex);

const log = (m: string) => console.error(`[deploy] ${m}`); // human notes on stderr; JSON on stdout

/** Submit + wait for inclusion; returns the emitted events. */
async function submit(call: any): Promise<any[]> {
  if (DEV_SEAL) {
    const signed = await call.sign(signer);
    await (client as any)._request("author_submitExtrinsic", ["0x" + Buffer.from(signed).toString("hex")]);
    await (client as any)._request("dev_newBlock", [{ count: 1 }]);
    const events = (await api.query.System.Events.getValue()) as any[];
    if (events.find((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed"))
      throw new Error("extrinsic failed on-chain");
    return events.map((e) => e.event);
  }
  const res = await call.signAndSubmit(signer);
  if (!res.ok) throw new Error(`extrinsic failed: ${JSON.stringify(res.dispatchError)}`);
  return res.events.map((e: any) => e.event ?? e);
}

async function ensureMapped() {
  try {
    await submit(api.tx.Revive.map_account());
    log("account mapped");
  } catch (e) {
    if (String(e).includes("AccountAlreadyMapped") || String(e).includes("failed")) log("account already mapped (or map skipped)");
    else throw e;
  }
}

async function instantiate(name: string, codePath: URL, ctorData: Uint8Array): Promise<Hex> {
  const code = readFileSync(codePath);
  const events = await submit(
    api.tx.Revive.instantiate_with_code({
      value: 0n,
      weight_limit: GAS,
      storage_deposit_limit: DEPOSIT,
      code: new Uint8Array(code),
      data: ctorData,
      salt: undefined,
    })
  );
  const inst = events.find((e: any) => e.type === "Revive" && e.value?.type === "Instantiated");
  if (!inst) throw new Error(`${name}: no Instantiated event — got ${JSON.stringify(events.map((e: any) => `${e.type}.${e.value?.type}`))}`);
  const addr = asHex(inst.value.value.contract);
  if (addr.length !== 42) throw new Error(`${name}: bad contract address ${addr}`);
  log(`${name} deployed at ${addr}`);
  return addr;
}

const fmtBal = (v: bigint) => `${v / 10_000_000_000n}.${((v % 10_000_000_000n) / 100_000_000n).toString().padStart(2, "0")}`;

// ------------------------------------------------------------------- run
log(`connecting ${WS} as ${deployer.address}`);
const spec = await api.constants.System.Version().then((v: any) => `${v.spec_name} ${v.spec_version}`);
log(`runtime: ${spec}`);

// Preflight: report the deployer's Asset Hub balance (gas + storage deposit
// come from HERE, not from a Bulletin allowance). `--check` stops here.
const acct = await api.query.System.Account.getValue(deployer.address);
const free = acct.data.free as bigint;
log(`deployer free balance: ${fmtBal(free)} PAS`);
if (args.includes("--check")) {
  const h160 = asHex(await api.apis.ReviveApi.address(deployer.address));
  console.log(JSON.stringify({ ok: true, command: "check", ws: WS, runtime: spec, deployer: deployer.address, h160, freePlanck: String(free), free: fmtBal(free) }));
  client.destroy();
  process.exit(0);
}
if (free < 2_000_000_000n) {
  log(`WARNING: balance looks low for contract deployment (gas + storage deposit). If deploy fails with a funds error, top up this account on Asset Hub Next.`);
}

await ensureMapped();
const deployerH160 = asHex(await api.apis.ReviveApi.address(deployer.address));
log(`deployer H160: ${deployerH160}`);

const hubDir = new URL("../../contracts/out-pvm/", import.meta.url);
const hub = await instantiate("MandateHub", new URL("src_MandateHub_sol_MandateHub.polkavm", hubDir), new Uint8Array(0));

// TaskEscrow constructor: (MandateHub hub, address arbiter). Solidity ctor
// calldata = ABI-encoded args (no selector). Arbiter defaults to the deployer.
const arbiter = (ARBITER_ARG ?? deployerH160) as Hex;
const escrowCtorHex = encodeAbiParameters([{ type: "address" }, { type: "address" }], [hub, arbiter]);
const escrowCtor = Uint8Array.from(Buffer.from(escrowCtorHex.slice(2), "hex"));
const escrow = await instantiate("TaskEscrow", new URL("src_TaskEscrow_sol_TaskEscrow.polkavm", hubDir), escrowCtor);

const out = { ok: true, ws: WS, runtime: spec, deployer: deployer.address, deployerH160, hub, escrow, arbiter };
const recordPath = new URL("../../ops/deployed.json", import.meta.url);
writeFileSync(recordPath, JSON.stringify(out, null, 2) + "\n");
log(`wrote ${recordPath.pathname}`);
console.log(JSON.stringify(out));
client.destroy();
process.exit(0);
