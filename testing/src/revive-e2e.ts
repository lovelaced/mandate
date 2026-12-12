/**
 * L2 e2e: MandateHub on the REAL Paseo Asset Hub Next runtime (chopsticks
 * fork). Everything forge cannot prove is proven here:
 *
 *   - resolc-compiled PolkaVM bytecode deploys via Revive.instantiate_with_code
 *   - account mapping (Revive.map_account / ReviveApi.address)
 *   - ecrecover works on pallet-revive (spec decision 13.6)
 *   - the three bands + kill path behave on-chain, reads via ReviveApi.call
 *     dry-runs — the same substrate-native path the daemon/studio use.
 *   - amounts: a payment moves exactly the planck it names, and the funded
 *     budget bounds payments. The contract counts in planck × the runtime's
 *     Revive.NativeToEthRatio, so every amount passed as an argument is scaled.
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
const charlie = keyring.addFromUri("//Charlie"); // stands in for the owner's phone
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
for (const who of [alice, bob, charlie]) {
  try {
    await tx(who, api.tx.Revive.map_account());
  } catch (e) {
    if (!String(e).includes("AccountAlreadyMapped")) throw e; // idempotent re-runs
  }
}
const aliceH160 = asHex(await api.apis.ReviveApi.address(alice.address));
const bobH160 = asHex(await api.apis.ReviveApi.address(bob.address));
const charlieH160 = asHex(await api.apis.ReviveApi.address(charlie.address));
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

// -------------------------------------------------------------------- units
// U is one whole token in planck (10 decimals on Paseo Asset Hub). An amount
// passed to the contract as an ARGUMENT is in the contract-side unit, planck ×
// RATIO; `c()` does that. The value attached to a call is native planck.
const U = 10_000_000_000n;
const RATIO = BigInt(await api.constants.Revive.NativeToEthRatio());
check("runtime exposes Revive.NativeToEthRatio", RATIO >= 1n, String(RATIO));
const c = (planck: bigint) => planck * RATIO;
const { encodeAddress } = await import("@polkadot/util-crypto");
/** free native balance (planck) of an H160 that has no mapped account: pallet-revive pads it with 0xEE */
async function freeOf(h160: Hex): Promise<bigint> {
  const id = Uint8Array.from(Buffer.from(h160.slice(2).padEnd(64, "e"), "hex"));
  const acct = await api.query.System.Account.getValue(encodeAddress(id, 0));
  return BigInt(acct?.data?.free ?? 0n);
}
const ED = BigInt(await api.constants.Balances.ExistentialDeposit());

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
  c(25n * U), // capPerEpoch: 25
  c(U / 2n), // autoCapPerAction: 0.5
  c(20n * U), // approvalCapPerAction: 20
  false,
], 30n * U); // budget: 30
const mandateId = 1n;
check("createMandate on-chain", (await read("sessionKeyOf", [mandateId])) === bobH160.toLowerCase() || String(await read("sessionKeyOf", [mandateId])).toLowerCase() === bobH160.toLowerCase());

const sink = "0x00000000000000000000000000000000000000AA";
await write(alice, "setAllowlist", [mandateId, sink, true]);

// ------------------------------------------------------------- band checks
const PAY = (4n * U) / 10n; // 0.4
const [bandAuto] = (await read("canExecute", [mandateId, sink, c(PAY)])) as [number, string];
const [bandAppr] = (await read("canExecute", [mandateId, sink, c(5n * U)])) as [number, string];
const [bandForb] = (await read("canExecute", [mandateId, sink, c(21n * U)])) as [number, string];
check("canExecute bands via ReviveApi dry-run", bandAuto === 2 && bandAppr === 1 && bandForb === 0, `got ${bandAuto},${bandAppr},${bandForb}`);

const sinkBefore = await freeOf(sink);
await write(bob, "execute", [mandateId, sink, c(PAY), "0x"]);
check("auto-band execute by session key", true);
// The first payment to an account that does not exist yet also carries the
// existential deposit, which the pallet takes from the caller, not the budget.
const moved = (await freeOf(sink)) - sinkBefore;
check("a 0.4 payment moves exactly 0.4 in native planck", moved === PAY || moved === PAY + ED, `sink gained ${moved} planck, expected ${PAY}`);

let forbidden = false;
try {
  await write(bob, "execute", [mandateId, sink, c(5n * U), "0x"]);
} catch (e) {
  forbidden = String(e).includes("REVERTED");
}
check("above-auto-cap execute() reverts on-chain", forbidden);

// The budget is a real bound: a mandate funded with 0.3 cannot pay 0.4, even
// though 0.4 is inside every cap.
const thinId = (await read("nextMandateId")) as bigint;
await write(alice, "createMandate", [
  "0x0000000000000000000000000000000000000000", bobH160, "0x" + "22".repeat(32), "cid-e2e-thin",
  now + 30n * DAY, 0n, DAY, c(25n * U), c(U / 2n), c(20n * U), false,
], (3n * U) / 10n);
await write(alice, "setAllowlist", [thinId, sink, true]);
let overBudget = false;
try {
  await write(bob, "execute", [thinId, sink, c(PAY), "0x"]);
} catch (e) {
  overBudget = String(e).includes("REVERTED");
}
check("a payment larger than the funded budget reverts", overBudget);

// -------------------------------------------- ecrecover / approval band 13.6
const appKey = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
await write(alice, "setApprovalSigner", [mandateId, appKey.address]);

const nonce = 1n;
const deadline = now + 600n;
const value = c(5n * U); // 5, in the contract-side unit: this is the number the contract hashes
// intentHash exactly as the contract computes it; block.chainid comes from
// pallet-revive's ChainId runtime constant
const evmChainId = BigInt(await api.constants.Revive.ChainId());
const intentHash = keccak256(encodeAbiParameters(
  [{ type: "uint64" }, { type: "address" }, { type: "uint128" }, { type: "bytes32" }, { type: "uint64" }, { type: "uint64" }, { type: "address" }, { type: "uint256" }],
  [mandateId, sink, value, keccak256("0x" as Hex), nonce, deadline, hub, evmChainId]
));
const digest = keccak256(concatHex(["0x19457468657265756d205369676e6564204d6573736167653a0a3332", intentHash]));
const sig = await appKey.sign({ hash: digest });
const sinkBeforeApproved = await freeOf(sink);
await write(bob, "executeWithApproval", [mandateId, sink, value, "0x", nonce, deadline, sig]);
check("ecrecover on pallet-revive: approval-band execution with app-key ECDSA sig", true);
check("an approved payment of 5 moves exactly 5", (await freeOf(sink)) - sinkBeforeApproved === 5n * U);

let replayed = false;
try {
  await write(bob, "executeWithApproval", [mandateId, sink, value, "0x", nonce, deadline, sig]);
} catch (e) {
  replayed = String(e).includes("REVERTED");
}
check("approval nonce is single-use (replay rejected)", replayed);

// ------------------------------------------------------- the owner's phone
// A second mandate, answered from a linked phone (//Charlie stands in for the
// Polkadot app's Mandate account). The phone links through a one-time invite,
// approves and declines the agent's requests, pauses and revokes.
const chainNow = async () => BigInt(await api.query.Timestamp.Now.getValue()) / 1000n;
const reverts = async (p: Promise<unknown>) => p.then(() => false, (e) => String(e).includes("REVERTED"));
const freeNative = async (ss58: string) => BigInt((await api.query.System.Account.getValue(ss58))?.data?.free ?? 0n);
const phoneId = (await read("nextMandateId")) as bigint;
await write(alice, "createMandate", [
  "0x0000000000000000000000000000000000000000", bobH160, "0x" + "33".repeat(32), "cid-e2e-phone",
  now + 30n * DAY, 0n, DAY, c(25n * U), c(U / 2n), c(20n * U), false,
], 30n * U);
await write(alice, "setAllowlist", [phoneId, sink, true]);

const invite = privateKeyToAccount(keccak256(("0x" + Buffer.from("mandate e2e invite").toString("hex")) as Hex));
await write(alice, "invitePhone", [phoneId, invite.address, (await chainNow()) + 3600n]);
const inviteDigest = (await read("phoneInviteDigest", [phoneId, charlieH160])) as Hex;
const inviteSig = await invite.signMessage({ message: { raw: inviteDigest } });
check("a copied invite signature does nothing for another account", await reverts(write(bob, "acceptPhone", [phoneId, inviteSig])));
await write(charlie, "acceptPhone", [phoneId, inviteSig]);
check("the phone links by invite", (await read("isPhone", [phoneId, charlieH160])) === true);

type Req = [bigint, Hex, bigint, Hex, bigint, number, Hex, bigint];
const req = async () => (await read("approvalRequestOf", [phoneId])) as Req;
await write(bob, "requestApproval", [phoneId, sink, c(5n * U), "0x", 600n]);
check("the agent opens request 1", (await req())[0] === 1n && (await req())[5] === 1);
check("the agent cannot approve its own request", await reverts(write(bob, "approveRequest", [phoneId, 1n])));
check("nothing is paid before approval", await reverts(write(bob, "executeApproved", [phoneId, "0x"])));
await write(charlie, "approveRequest", [phoneId, 1n]);
const sinkBeforePhone = await freeOf(sink);
await write(bob, "executeApproved", [phoneId, "0x"]);
check("a phone-approved payment of 5 moves exactly 5", (await freeOf(sink)) - sinkBeforePhone === 5n * U);
check("the request reads as paid", (await req())[5] === 4);

await write(bob, "requestApproval", [phoneId, sink, c(3n * U), "0x", 600n]);
await write(charlie, "declineRequest", [phoneId, 2n]);
check("a declined request cannot be paid", await reverts(write(bob, "executeApproved", [phoneId, "0x"])));

await write(bob, "requestApproval", [phoneId, sink, c(3n * U), "0x", 1n]); // a one-second window
await (client as any)._request("dev_newBlock", [{ count: 1 }]); // reads see the head block's clock; move it on
check("an unanswered request expires", (await req())[5] === 6, `state ${(await req())[5]}`);
check("an expired request cannot be approved", await reverts(write(charlie, "approveRequest", [phoneId, 3n])));

await write(charlie, "pause", [phoneId]);
check("the phone can pause", (await read("isLive", [phoneId])) === false);
check("the phone cannot unpause", await reverts(write(charlie, "unpause", [phoneId])));
await write(alice, "unpause", [phoneId]);
const ownerBefore = await freeNative(alice.address);
await write(charlie, "revoke", [phoneId]);
const swept = (await freeNative(alice.address)) - ownerBefore;
check("revoke from the phone sends the remaining 25 to the owner", swept === 25n * U, `owner gained ${swept} planck`);

// ---------------------------------------------------------------- kill path
await write(alice, "pause", [mandateId]);
let pausedBlocked = false;
try {
  await write(bob, "execute", [mandateId, sink, c(U / 10n), "0x"]);
} catch (e) {
  pausedBlocked = String(e).includes("REVERTED");
}
check("pause blocks execution next block", pausedBlocked);
await write(alice, "unpause", [mandateId]);
await write(alice, "revoke", [mandateId]);
let revokedBlocked = false;
try {
  await write(bob, "execute", [mandateId, sink, c(U / 10n), "0x"]);
} catch (e) {
  revokedBlocked = String(e).includes("REVERTED");
}
check("revoke is terminal", revokedBlocked);

console.log(`\n══ revive e2e: ${passed} checks green on the real Asset Hub Next runtime ══`);
client.destroy();
process.exit(0);
