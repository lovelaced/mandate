/**
 * L2 e2e: MandateHub on the REAL Paseo Asset Hub Next runtime (chopsticks
 * fork). Everything forge cannot prove is proven here:
 *
 *   - resolc-compiled PolkaVM bytecode deploys via Revive.instantiate_with_code
 *   - account mapping (Revive.map_account / ReviveApi.address)
 *   - ecrecover works on pallet-revive (spec decision 13.6)
 *   - the three bands + kill path behave on-chain, reads via ReviveApi.call
 *     dry-runs — the same substrate-native path the daemon/studio use.
 *
 * Prereq: chopsticks running —
 *   npx @acala-network/chopsticks --config testing/chopsticks/paseo-asset-hub-next.yml
 * Then:  npm run e2e:revive -w @mandate/testing
 */
import { readFileSync } from "node:fs";
import { createClient, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import { encodeFunctionData, decodeFunctionResult, keccak256, encodeAbiParameters, concatHex, type Abi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const WS = process.env.CHOPSTICKS_WS ?? "ws://localhost:8000";
const GAS = { ref_time: 500_000_000_000n, proof_size: 5_000_000n };
const DEPOSIT = 100_000_000_000_000n;

let passed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (!cond) {
    console.error(`✗ ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`✓ ${name}`);
}

await cryptoWaitReady();
const keyring = new Keyring({ type: "sr25519" });
const alice = keyring.addFromUri("//Alice"); // owner
const bob = keyring.addFromUri("//Bob"); // session key
const signerOf = (pair: typeof alice) => getPolkadotSigner(pair.publicKey, "Sr25519", (m) => pair.sign(m));

const client = createClient(getWsProvider(WS));
const asHex = (v: any): Hex => typeof v === "string" ? (v as Hex) : typeof v?.asHex === "function" ? v.asHex() : (Binary.toHex(v) as Hex);
const api = client.getUnsafeApi() as any;

const hubAbi = JSON.parse(readFileSync(new URL("../../contracts/out-pvm/src_MandateHub_sol_MandateHub.abi", import.meta.url), "utf8")) as Abi;
const hubCode = readFileSync(new URL("../../contracts/out-pvm/src_MandateHub_sol_MandateHub.polkavm", import.meta.url));

/**
 * Submit + seal one block via chopsticks' dev API. PAPI's transaction_v1
 * watch path doesn't fit manual block building; the legacy author submit +
 * dev_newBlock is deterministic: one tx, one block, events inspected.
 */
const j = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? String(x) : x));
async function tx(pair: typeof alice, call: any) {
  const signed = await call.sign(signerOf(pair));
  const hex = "0x" + Buffer.from(signed).toString("hex");
  await (client as any)._request("author_submitExtrinsic", [hex]);
  await (client as any)._request("dev_newBlock", [{ count: 1 }]);
  const events = (await api.query.System.Events.getValue()) as any[];
  const failed = events.find((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed");
  if (failed) throw new Error(`tx failed: ${j(failed.event.value.value)}`);
  return { events: events.map((e) => e.event) };
}

// ------------------------------------------------------------- map accounts
console.log(`connecting ${WS} …`);
for (const who of [alice, bob]) {
  try {
    await tx(who, api.tx.Revive.map_account());
  } catch (e) {
    if (!String(e).includes("AccountAlreadyMapped")) throw e; // idempotent re-runs
  }
}
const aliceH160 = asHex(await api.apis.ReviveApi.address(alice.address));
const bobH160 = asHex(await api.apis.ReviveApi.address(bob.address));
check("accounts mapped", /^0x[0-9a-fA-F]{40}$/.test(aliceH160) && /^0x[0-9a-fA-F]{40}$/.test(bobH160));

// ----------------------------------------------------------------- deploy
const inst = await tx(alice, api.tx.Revive.instantiate_with_code({
  value: 0n,
  weight_limit: GAS,
  storage_deposit_limit: DEPOSIT,
  code: new Uint8Array(hubCode),
  data: new Uint8Array(0),
  salt: undefined,
}));
const instantiated = inst.events.find((e: any) => e.type === "Revive" && e.value.type === "Instantiated");
const hub = asHex(instantiated?.value.value.contract);
check("MandateHub deployed via Revive.instantiate_with_code", !!hub && hub.length === 42, j(inst.events.map((e: any) => `${e.type}.${e.value?.type}`)));
console.log(`  hub: ${hub}`);

// helpers: dry-run read + signed call through pallet-revive
async function read(fn: string, args: unknown[] = []) {
  const data = encodeFunctionData({ abi: hubAbi, functionName: fn, args });
  const dry = await api.apis.ReviveApi.call(alice.address, hub.toLowerCase(), 0n, undefined, undefined, Binary.fromHex(data));
  if (!dry.result.success) throw new Error(`${fn} dry-run dispatch failure: ${JSON.stringify(dry.result.value)}`);
  if (dry.result.value.flags & 1) throw new Error(`${fn} reverted`);
  return decodeFunctionResult({ abi: hubAbi, functionName: fn, data: asHex(dry.result.value.data) });
}
async function write(pair: typeof alice, fn: string, args: unknown[], value = 0n) {
  const data = encodeFunctionData({ abi: hubAbi, functionName: fn, args });
  // pre-flight dry-run: surface reverts without submitting
  const dry = await api.apis.ReviveApi.call(pair.address, hub.toLowerCase(), value, undefined, undefined, Binary.fromHex(data));
  if (!dry.result.success || dry.result.value.flags & 1) {
    throw new Error(`REVERTED:${fn}`);
  }
  return tx(pair, api.tx.Revive.call({
    dest: hub.toLowerCase(),
    value,
    weight_limit: GAS,
    storage_deposit_limit: DEPOSIT,
    data: Binary.fromHex(data),
  }));
}

// ------------------------------------------------------------ createMandate
const DAY = 86_400n;
const now = BigInt(Math.floor(Date.now() / 1000));
await write(alice, "createMandate", [
  "0x0000000000000000000000000000000000000000", // guardian
  bobH160, // session key
  "0x" + "11".repeat(32), // manifestHash
  "cid-e2e",
  now + 30n * DAY, // expiry
  0n, // heartbeatEvery
  DAY, // epochLen
  25_000_000_000_000n, // capPerEpoch (25 PAS-ish)
  500_000_000_000n, // autoCapPerAction
  20_000_000_000_000n, // approvalCapPerAction
  false,
], 30_000_000_000_000n);
const mandateId = 1n;
check("createMandate on-chain", (await read("sessionKeyOf", [mandateId])) === bobH160.toLowerCase() || String(await read("sessionKeyOf", [mandateId])).toLowerCase() === bobH160.toLowerCase());

const sink = "0x00000000000000000000000000000000000000AA";
await write(alice, "setAllowlist", [mandateId, sink, true]);

// ------------------------------------------------------------- band checks
const [bandAuto] = (await read("canExecute", [mandateId, sink, 400_000_000_000n])) as [number, string];
const [bandAppr] = (await read("canExecute", [mandateId, sink, 5_000_000_000_000n])) as [number, string];
const [bandForb] = (await read("canExecute", [mandateId, sink, 21_000_000_000_000n])) as [number, string];
check("canExecute bands via ReviveApi dry-run", bandAuto === 2 && bandAppr === 1 && bandForb === 0, `got ${bandAuto},${bandAppr},${bandForb}`);

await write(bob, "execute", [mandateId, sink, 400_000_000_000n, "0x"]);
check("auto-band execute by session key", true);

let forbidden = false;
try {
  await write(bob, "execute", [mandateId, sink, 5_000_000_000_000n, "0x"]);
} catch (e) {
  forbidden = String(e).includes("REVERTED");
}
check("above-auto-cap execute() reverts on-chain", forbidden);

// -------------------------------------------- ecrecover / approval band 13.6
const appKey = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
await write(alice, "setApprovalSigner", [mandateId, appKey.address]);

const nonce = 1n;
const deadline = now + 600n;
const value = 5_000_000_000_000n;
// intentHash exactly as the contract computes it; block.chainid comes from
// pallet-revive's ChainId runtime constant
const evmChainId = BigInt(await api.constants.Revive.ChainId());
const intentHash = keccak256(encodeAbiParameters(
  [{ type: "uint64" }, { type: "address" }, { type: "uint128" }, { type: "bytes32" }, { type: "uint64" }, { type: "uint64" }, { type: "address" }, { type: "uint256" }],
  [mandateId, sink, value, keccak256("0x" as Hex), nonce, deadline, hub, evmChainId]
));
const digest = keccak256(concatHex(["0x19457468657265756d205369676e6564204d6573736167653a0a3332", intentHash]));
const sig = await appKey.sign({ hash: digest });
await write(bob, "executeWithApproval", [mandateId, sink, value, "0x", nonce, deadline, sig]);
check("ecrecover on pallet-revive: approval-band execution with app-key ECDSA sig", true);

let replayed = false;
try {
  await write(bob, "executeWithApproval", [mandateId, sink, value, "0x", nonce, deadline, sig]);
} catch (e) {
  replayed = String(e).includes("REVERTED");
}
check("approval nonce is single-use (replay rejected)", replayed);

// ---------------------------------------------------------------- kill path
await write(alice, "pause", [mandateId]);
let pausedBlocked = false;
try {
  await write(bob, "execute", [mandateId, sink, 100_000_000_000n, "0x"]);
} catch (e) {
  pausedBlocked = String(e).includes("REVERTED");
}
check("pause blocks execution next block", pausedBlocked);
await write(alice, "unpause", [mandateId]);
await write(alice, "revoke", [mandateId]);
let revokedBlocked = false;
try {
  await write(bob, "execute", [mandateId, sink, 100_000_000_000n, "0x"]);
} catch (e) {
  revokedBlocked = String(e).includes("REVERTED");
}
check("revoke is terminal", revokedBlocked);

console.log(`\n══ revive e2e: ${passed} checks green on the real Asset Hub Next runtime ══`);
client.destroy();
process.exit(0);
