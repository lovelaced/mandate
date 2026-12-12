/**
 * Local testnet playground. One command stands up a private copy of the real
 * Paseo Asset Hub Next runtime (via chopsticks — real pallet-revive, real
 * semantics), deploys MandateHub + TaskEscrow, creates a mandate with sensible
 * playground rules, writes ops/local.env, prints a cheat-sheet, and stays up
 * so you can poke around with the CLI, the daemon, the studio and the watcher.
 *
 *   npm run local          # start chain + deploy + set up + keep alive
 *
 * Everything writes with --dev-seal (chopsticks seals a block per tx); reads
 * are free ReviveApi dry-runs. Ctrl-C tears the chain down.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { createClient, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import { encodeFunctionData, type Abi, type Hex } from "viem";
import { signBody, hashBody, type Manifest } from "@mandate/core";

const WS = "ws://localhost:8000";
const CONFIG = new URL("../chopsticks/paseo-asset-hub-next.yml", import.meta.url).pathname;
const RECORD_DIR = new URL("../../studio/public/record/", import.meta.url).pathname;
const ENV_PATH = new URL("../../ops/local.env", import.meta.url).pathname;
const SINK = "0x00000000000000000000000000000000000000AA" as Hex;
const U = 10_000_000_000n; // 1.00
const GAS = { ref_time: 800_000_000_000n, proof_size: 8_000_000n };
const DEPOSIT = 200_000_000_000_000n;

const DEPLOY_ABI = [
  { type: "function", name: "createMandate", inputs: [
    { name: "guardian", type: "address" }, { name: "sessionKey", type: "address" },
    { name: "manifestHash", type: "bytes32" }, { name: "manifestCid", type: "string" },
    { name: "expiry", type: "uint64" }, { name: "heartbeatEvery", type: "uint64" },
    { name: "epochLen", type: "uint64" }, { name: "capPerEpoch", type: "uint128" },
    { name: "autoCapPerAction", type: "uint128" }, { name: "approvalCapPerAction", type: "uint128" },
    { name: "approveUnknownTargets", type: "bool" },
  ], outputs: [{ type: "uint64" }], stateMutability: "payable" },
  { type: "function", name: "setAllowlist", inputs: [{ name: "id", type: "uint64" }, { name: "target", type: "address" }, { name: "ok", type: "bool" }], outputs: [], stateMutability: "nonpayable" },
] as const satisfies Abi;

const c = { dim: "\x1b[2m", b: "\x1b[1m", grn: "\x1b[32m", cyan: "\x1b[36m", yel: "\x1b[33m", r: "\x1b[0m" };
const log = (m: string) => console.log(`${c.dim}[local]${c.r} ${m}`);

// ---- 1. chain -----------------------------------------------------------
// A raw TCP probe with a hard timeout. PAPI's WS provider retries a refused
// connection forever, so probing via getFinalizedBlock() would hang when the
// port is closed — never use it to test liveness of a maybe-absent chain.
async function reachable(): Promise<boolean> {
  const net = await import("node:net");
  return new Promise<boolean>((resolve) => {
    const sock = net.connect(8000, "localhost");
    const done = (v: boolean) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(1500, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

const CHAIN_LOG = new URL("../../ops/local-chain.log", import.meta.url).pathname;
let chain: ChildProcess | null = null;
if (await reachable()) {
  log(`chain already up at ${WS}, reusing it`);
} else {
  log(`starting chopsticks fork of Paseo Asset Hub Next… (logs → ops/local-chain.log)`);
  const { openSync } = await import("node:fs");
  const out = openSync(CHAIN_LOG, "w");
  chain = spawn("npx", ["@acala-network/chopsticks@latest", "--config", CONFIG], {
    stdio: ["ignore", out, out], // capture, so a failed boot is diagnosable
  });
  let exited: number | null = null;
  chain.on("exit", (code) => { exited = code ?? -1; });
  let up = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (exited !== null) {
      const tail = readFileSync(CHAIN_LOG, "utf8").split("\n").slice(-6).join("\n");
      throw new Error(`chopsticks exited (code ${exited}). Is port 8000 already in use?\n${tail}`);
    }
    if (await reachable()) { up = true; break; }
  }
  if (!up) throw new Error(`chopsticks didn't come up on port 8000 within 120 seconds. See ops/local-chain.log`);
  log(`chain up at ${WS}`);
}

// ---- 2. deploy + mandate ------------------------------------------------
await cryptoWaitReady();
const k = new Keyring({ type: "sr25519" });
const alice = k.addFromUri("//Alice"); // owner
const bob = k.addFromUri("//Bob"); // session key
const client = createClient(getWsProvider(WS));
const api = client.getUnsafeApi() as any;
const sign = (p: typeof alice) => getPolkadotSigner(p.publicKey, "Sr25519", (m) => p.sign(m));
const asHex = (v: any): Hex => (typeof v === "string" ? v : ("0x" + Buffer.from(v).toString("hex"))) as Hex;

async function tx(pair: typeof alice, call: any): Promise<any[]> {
  const signed = await call.sign(sign(pair));
  await (client as any)._request("author_submitExtrinsic", ["0x" + Buffer.from(signed).toString("hex")]);
  await (client as any)._request("dev_newBlock", [{ count: 1 }]);
  const ev = (await api.query.System.Events.getValue()) as any[];
  if (ev.find((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed")) throw new Error("extrinsic failed");
  return ev.map((e) => e.event);
}
async function hubCall(pair: typeof alice, hub: Hex, fn: string, args: unknown[], value = 0n) {
  const data = encodeFunctionData({ abi: DEPLOY_ABI, functionName: fn as never, args: args as never });
  return tx(pair, api.tx.Revive.call({ dest: hub.toLowerCase(), value, weight_limit: GAS, storage_deposit_limit: DEPOSIT, data: Binary.fromHex(data) }));
}

for (const who of [alice, bob]) {
  try { await tx(who, api.tx.Revive.map_account()); } catch { /* already mapped */ }
}
const bobH160 = asHex(await api.apis.ReviveApi.address(bob.address));

const pvm = new URL("../../contracts/out-pvm/", import.meta.url);
log("deploying MandateHub + TaskEscrow…");
const inst = await tx(alice, api.tx.Revive.instantiate_with_code({
  value: 0n, weight_limit: GAS, storage_deposit_limit: DEPOSIT,
  code: new Uint8Array(readFileSync(new URL("src_MandateHub_sol_MandateHub.polkavm", pvm))),
  data: new Uint8Array(0), salt: undefined,
}));
const hub = asHex(inst.find((e: any) => e.type === "Revive" && e.value?.type === "Instantiated").value.value.contract);
// TaskEscrow ctor calldata = ABI-encoded (hub, arbiter), no selector. Arbiter = owner.
const { encodeAbiParameters } = await import("viem");
const aliceH160 = asHex(await api.apis.ReviveApi.address(alice.address));
const escrowCtor = Uint8Array.from(Buffer.from(encodeAbiParameters([{ type: "address" }, { type: "address" }], [hub, aliceH160]).slice(2), "hex"));
const einst = await tx(alice, api.tx.Revive.instantiate_with_code({
  value: 0n, weight_limit: GAS, storage_deposit_limit: DEPOSIT,
  code: new Uint8Array(readFileSync(new URL("src_TaskEscrow_sol_TaskEscrow.polkavm", pvm))),
  data: escrowCtor, salt: undefined,
}));
const escrow = asHex(einst.find((e: any) => e.type === "Revive" && e.value?.type === "Instantiated").value.value.contract);
log(`${c.grn}MandateHub${c.r} ${hub}`);
log(`${c.grn}TaskEscrow${c.r} ${escrow}`);

// a signed playground manifest + a mandate bound to it
rmSync(RECORD_DIR, { recursive: true, force: true });
mkdirSync(RECORD_DIR, { recursive: true });
const manifest = signBody<Manifest>(
  {
    v: "mandate/manifest/1", agentName: "playground", owner: asHex(alice.publicKey), authMode: "key",
    alias: null, ringContext: null,
    model: { provider: "local", id: "llama-3.3-70b-instruct-q4_K_M", mode: "open-pinned", weightsHash: ("0x" + "ab".repeat(32)) as Hex, runtime: "llama.cpp b4600, metal", params: { temperature: "0", seed: "42", topP: "1" } },
    systemPrompt: "You are the local playground agent. Buy a small fixed amount on schedule; never improvise; refuse anything outside the mandate.",
    policy: { description: "local poke-around agent", intents: ["transfer"], hardLimits: "0.5 auto / 20 approval / 25 daily", approvalPolicy: "phone approval 0.5–20", inferenceBudget: { unit: "tokens", perEpoch: "100000", enforcement: "daemon-local (NOT on-chain — see §8.2)" } },
    tools: [{ name: "product-sdk", version: "pinned" }], created: String(Date.now()),
  },
  alice
);
writeFileSync(RECORD_DIR + "manifest.json", JSON.stringify(manifest));

// MandateHub counts money in the contract-side unit: planck × the runtime's
// Revive.NativeToEthRatio. Caps travel as call arguments, so they are scaled
// here. The budget is the call's value, which the pallet scales by itself.
const RATIO = BigInt(await api.constants.Revive.NativeToEthRatio());
const now = BigInt(Math.floor(Date.now() / 1000));
await hubCall(alice, hub, "createMandate", [
  "0x0000000000000000000000000000000000000000", bobH160,
  hashBody(manifest), "record/manifest.json",
  now + 30n * 86_400n, 0n, 86_400n,
  25n * U * RATIO, (U / 2n) * RATIO, 20n * U * RATIO, false, // 25 daily / 0.5 auto / 20 approval
], 30n * U); // a budget of 30
await hubCall(alice, hub, "setAllowlist", [1n, SINK, true]);
log(`mandate ${c.grn}#1${c.r} issued: holds 30.00 PAS, pays up to 0.50 PAS on its own and up to 20.00 PAS with approval, 25.00 PAS a day at most, only to ${SINK.slice(0, 10)}…`);
client.destroy();

// ---- 3. env + cheat-sheet -----------------------------------------------
const env = [
  `# Mandate local testnet. Load it with: \`source ops/local.env\``,
  `export MANDATE_WS=${WS}`,
  `export MANDATE_HUB=${hub}`,
  `export MANDATE_ESCROW=${escrow}`,
  `export MANDATE_ID=1`,
  `export MANDATE_SINK=${SINK}`,
  `export MANDATE_OWNER_SURI=//Alice`,
  `export MANDATE_SESSION_SURI=//Bob`,
  `export MANDATE_SESSION_H160=${bobH160}   # //Bob, mapped: what \`mandated create --session\` wants`,
  ``,
].join("\n");
writeFileSync(ENV_PATH, env);

const D = "node daemon/dist/src/index.js";
console.log(`
${c.b}${c.grn}══ local testnet ready ══${c.r}

  chain   ${c.cyan}${WS}${c.r}   (chopsticks fork of Paseo Asset Hub Next)
  hub     ${c.cyan}${hub}${c.r}
  mandate ${c.cyan}#1${c.r}  ·  owner //Alice  ·  session //Bob

${c.b}Load the addresses into your shell:${c.r}
  ${c.yel}source ops/local.env${c.r}

${c.b}Poke around. Every command adds ${c.dim}--ws $MANDATE_WS --dev-seal${c.r}${c.b}:${c.r}

  ${c.dim}# see the rules in plain words${c.r}
  ${D} rules list
  ${c.dim}# is the mandate live, what does it hold, what may it spend?${c.r}
  ${D} status --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS --dev-seal
  ${c.dim}# run the agent; it writes a live record the studio shows${c.r}
  ${D} up --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS \\
      --target $MANDATE_SINK --value 0.4 --interval 1.5s \\
      --manifest studio/public/record/manifest.json \\
      --record studio/public/record --wal /tmp/mandate-local-wal \\
      --max-actions 5 --dev-seal
  ${c.dim}# the kill switches (owner)${c.r}
  ${D} pause  --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS --dev-seal
  ${D} revoke --hub $MANDATE_HUB --mandate 1 --ws $MANDATE_WS --yes --dev-seal

${c.b}Watch it in the studio${c.r} (Audit page reads the record the agent writes):
  ${c.yel}npm run dev -w @mandate/studio${c.r}   ${c.dim}→ open the printed URL, go to #/audit${c.r}

${c.b}Verify the record yourself, trusting nothing:${c.r}
  node watcher-cli/dist/index.js verify --file studio/public/record/receipts.jsonl \\
      --manifest studio/public/record/manifest.json

${c.dim}Ctrl-C to tear the chain down.${c.r}
`);

if (chain) {
  const stop = () => { chain?.kill(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise(() => {}); // keep the chain alive until Ctrl-C
} else {
  process.exit(0);
}
