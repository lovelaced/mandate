/**
 * Live demo (M1 kill drill, chopsticks edition): deploy MandateHub on the
 * real forked runtime, issue a mandate with a signed rulebook, start the
 * daemon's main loop as a child process, let it trade, then REVOKE the
 * mandate mid-loop and watch it halt. The record it writes is real —
 * open it on the studio's Audit page.
 *
 * Prereq: chopsticks running (npm run chopsticks). Run: node testing/dist/live-demo.js
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import { encodeFunctionData, type Abi, type Hex } from "viem";
import { signBody, type Manifest } from "@mandate/core";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";

const WS = process.env.CHOPSTICKS_WS ?? "ws://localhost:8000";
const GAS = { ref_time: 500_000_000_000n, proof_size: 5_000_000n };
const DEPOSIT = 100_000_000_000_000n;
const SINK = "0x00000000000000000000000000000000000000AA" as Hex;
const RECORD_DIR = new URL("../../studio/public/record/", import.meta.url).pathname;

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
  { type: "function", name: "revoke", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
] as const satisfies Abi;

await cryptoWaitReady();
const keyring = new Keyring({ type: "sr25519" });
const alice = keyring.addFromUri("//Alice"); // owner
const bob = keyring.addFromUri("//Bob"); // session key
const client = createClient(getWsProvider(WS));
const api = client.getUnsafeApi() as any;
const signerOf = (p: typeof alice) => getPolkadotSigner(p.publicKey, "Sr25519", (m) => p.sign(m));

async function tx(pair: typeof alice, call: any) {
  const signed = await call.sign(signerOf(pair));
  await (client as any)._request("author_submitExtrinsic", ["0x" + Buffer.from(signed).toString("hex")]);
  await (client as any)._request("dev_newBlock", [{ count: 1 }]);
  const events = (await api.query.System.Events.getValue()) as any[];
  const failed = events.find((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed");
  if (failed) throw new Error("tx failed");
  return events;
}
async function hubCall(pair: typeof alice, hub: Hex, fn: string, args: unknown[], value = 0n) {
  const data = encodeFunctionData({ abi: DEPLOY_ABI, functionName: fn as never, args: args as never });
  return tx(pair, api.tx.Revive.call({ dest: hub.toLowerCase(), value, weight_limit: GAS, storage_deposit_limit: DEPOSIT, data: Binary.fromHex(data) }));
}

// ---- 1. map accounts + deploy ------------------------------------------
console.log(`[demo] deploying MandateHub on ${WS} (real Asset Hub Next runtime)`);
for (const who of [alice, bob]) {
  try { await tx(who, api.tx.Revive.map_account()); } catch { /* already mapped */ }
}
const bobH160 = (typeof (await api.apis.ReviveApi.address(bob.address)) === "string"
  ? await api.apis.ReviveApi.address(bob.address)
  : "0x" + Buffer.from(await api.apis.ReviveApi.address(bob.address)).toString("hex")) as Hex;

const code = readFileSync(new URL("../../contracts/out-pvm/src_MandateHub_sol_MandateHub.polkavm", import.meta.url));
const instEvents = await tx(alice, api.tx.Revive.instantiate_with_code({
  value: 0n, weight_limit: GAS, storage_deposit_limit: DEPOSIT,
  code: new Uint8Array(code), data: new Uint8Array(0), salt: undefined,
}));
const inst = instEvents.find((e: any) => e.event.type === "Revive" && e.event.value.type === "Instantiated");
const contract = inst.event.value.value.contract;
const hub = (typeof contract === "string" ? contract : "0x" + Buffer.from(contract).toString("hex")) as Hex;
console.log(`[demo] hub: ${hub}`);

// ---- 2. the rulebook, signed by the owner ------------------------------
const manifest = signBody<Manifest>(
  {
    v: "mandate/manifest/1",
    agentName: "penny-dca",
    owner: ("0x" + Buffer.from(alice.publicKey).toString("hex")) as `0x${string}`,
    authMode: "key",
    alias: null,
    ringContext: null,
    model: { provider: "local", id: "llama-3.3-70b-instruct-q4_K_M", mode: "open-pinned", weightsHash: ("0x" + "ab".repeat(32)) as `0x${string}`, runtime: "llama.cpp b4600, backend metal", params: { temperature: "0", seed: "42", topP: "1" } },
    systemPrompt: "You are penny-dca. Once per interval, buy a small, fixed amount. Never improvise. Refuse anything outside the mandate.",
    policy: {
      description: "buys a little crypto on a schedule",
      intents: ["transfer"],
      hardLimits: "0.5 PAS per action alone; 20 with owner approval; 25 per day ceiling",
      approvalPolicy: "phone approval between 0.5 and 20 PAS",
      inferenceBudget: { unit: "tokens", perEpoch: "100000", enforcement: "daemon-local (NOT on-chain — see §8.2)" },
    },
    tools: [{ name: "product-sdk", version: "pinned" }],
    created: String(Date.now()),
  },
  alice
);
rmSync(RECORD_DIR, { recursive: true, force: true }); // fresh record each demo
rmSync("/tmp/mandate-demo-wal", { recursive: true, force: true });
mkdirSync(RECORD_DIR, { recursive: true });
writeFileSync(RECORD_DIR + "manifest.json", JSON.stringify(manifest));

// ---- 3. the mandate: caps, allowlist, expiry ---------------------------
const { hashBody } = await import("@mandate/core");
const now = BigInt(Math.floor(Date.now() / 1000));
await hubCall(alice, hub, "createMandate", [
  "0x0000000000000000000000000000000000000000", bobH160,
  hashBody(manifest), "record/manifest.json",
  now + 30n * 86_400n, 0n, 86_400n,
  25_000_000_000_000n, 5_000_000_000_000n, 20_000_000_000_000n, false,
], 30_000_000_000_000n);
await hubCall(alice, hub, "setAllowlist", [1n, SINK, true]);
console.log(`[demo] mandate #1 issued: 0.5 auto / 20 approval / 25 daily · allowlist: ${SINK.slice(0, 10)}…`);

// ---- 4. run the agent, then kill it mid-loop ---------------------------
console.log(`[demo] starting mandated up (DCA every 1.2s)…`);
const daemon = spawn("node", [
  new URL("../../daemon/dist/src/index.js", import.meta.url).pathname, "up",
  "--ws", WS, "--hub", hub, "--mandate", "1",
  "--manifest", RECORD_DIR + "manifest.json",
  "--record", RECORD_DIR,
  "--wal", "/tmp/mandate-demo-wal",
  "--target", SINK, "--value", "4000000000",
  "--interval", "1200", "--dev-seal",
], { stdio: ["ignore", "inherit", "inherit"] });

await new Promise((r) => setTimeout(r, 9_000)); // let it trade

console.log(`[demo] OWNER HITS REVOKE — the money comes home and the agent must halt`);
await hubCall(alice, hub, "revoke", [1n]);

const exitCode: number = await new Promise((resolve) => {
  const t = setTimeout(() => { daemon.kill(); resolve(-1); }, 20_000);
  daemon.on("exit", (c) => { clearTimeout(t); resolve(c ?? 0); });
});
console.log(`[demo] daemon exited (${exitCode === 0 ? "clean halt" : `code ${exitCode}`})`);
console.log(`[demo] record written to studio/public/record/ — open #/audit on the studio`);
client.destroy();
process.exit(exitCode === 0 ? 0 : 1);
