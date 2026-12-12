#!/usr/bin/env node
/**
 * mandate-phone: the paired-computer way to answer a Mandate agent.
 *
 * Your computer pairs with the Polkadot app on your phone by QR (a nightly or
 * debug build for now). From then on, every action here is a transaction from
 * your phone's Mandate account: the computer builds it, the phone shows it and
 * asks you to sign, the computer sends it. Fees come from the app's smart
 * contract allowance, so the account needs no PAS.
 *
 * Kept out of Mandate's main install on purpose: its SDK is large.
 *   cd phone-cli && npm install && node mandate-phone.mjs help
 */
import { createInterface } from "node:readline/promises";
import {
  createTerminalAdapter, createSessionSigner, deriveProductPublicKey, renderQrCode, requestResourceAllocation,
} from "@parity/product-sdk-terminal";
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { encodeFunctionData, decodeFunctionResult, keccak256, hexToBytes, bytesToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HELP = `mandate-phone: answer your Mandate agent from a computer paired with your phone

  mandate-phone pair --hub <H160> [--invite <code>]
      Pair this computer with the Polkadot app (scan the QR with your phone),
      and with --invite (from \`mandated phone invite\`) link your phone's
      Mandate account to that mandate.
  mandate-phone approvals --hub <H160> --mandate <id>
      Stay running; when the agent asks to pay, show it here, and if you
      approve or decline, your phone asks you to sign that answer.
  mandate-phone pause  --hub <H160> --mandate <id>
  mandate-phone revoke --hub <H160> --mandate <id> --yes
  mandate-phone whoami          your phone's Mandate account
  mandate-phone logout          end the pairing and tell the phone

  --ws <url>     chain endpoint (default: Paseo Asset Hub Next)
  --app <name>   the Mandate mini app's name (default: mandateapp.paseo);
                 it fixes which account on your phone answers`;

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (n, d) => {
  const i = args.indexOf(`--${n}`);
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
  if (d !== undefined) return d;
  console.error(`mandate-phone: missing --${n}`);
  process.exit(2);
};
const APP = flag("app", "mandateapp.paseo");
const WS = flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io");

const ABI = [
  { type: "function", name: "isLive", inputs: [{ type: "uint64" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  { type: "function", name: "isPhone", inputs: [{ type: "uint64" }, { type: "address" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  { type: "function", name: "phoneInviteDigest", inputs: [{ type: "uint64" }, { type: "address" }], outputs: [{ type: "bytes32" }], stateMutability: "view" },
  { type: "function", name: "approvalRequestOf", inputs: [{ type: "uint64" }], outputs: [
    { type: "uint64" }, { type: "address" }, { type: "uint128" }, { type: "bytes32" }, { type: "uint64" }, { type: "uint8" }, { type: "bytes32" }, { type: "uint64" },
  ], stateMutability: "view" },
  { type: "function", name: "acceptPhone", inputs: [{ type: "uint64" }, { type: "bytes" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "approveRequest", inputs: [{ type: "uint64" }, { type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "declineRequest", inputs: [{ type: "uint64" }, { type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "pause", inputs: [{ type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "revoke", inputs: [{ type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
];
const STATES = ["none", "open", "approved", "declined", "paid", "cancelled", "expired"];
const EMPTY = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";
// planck → "1.00 PAS", "0.004 PAS", "12,500.00 PAS"; never rounds a value away
const pas = (planck) => {
  const frac = (planck % 10_000_000_000n).toString().padStart(10, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${(planck / 10_000_000_000n).toLocaleString("en-US")}.${frac} PAS`;
};
const clock = (sec) => new Date(Number(sec) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

if (!cmd || cmd === "help" || cmd === "--help") {
  console.log(HELP);
  process.exit(0);
}

const adapter = await createTerminalAdapter({ appId: APP, hostMetadata: { name: "Mandate on this computer" } });
let client;
try {
  if (cmd === "logout") {
    await adapter.logout();
    console.log("This computer is no longer paired with your phone.");
    process.exit(0);
  }
  await adapter.login({
    reason: "Answer your Mandate agent from this computer",
    onPairing: async (link) => {
      console.log("Scan this with your phone's camera, then tap Link in the Polkadot app:\n");
      console.log(await renderQrCode(link));
    },
  });
  const pub = await deriveProductPublicKey(adapter, { productId: APP, derivationIndex: 0 });
  const h160 = `0x${keccak256(pub).slice(-40)}`;
  const { AccountId } = await import("@polkadot-api/substrate-bindings");
  const ss58 = AccountId().dec(pub);
  if (cmd === "whoami") {
    console.log(`Your phone's Mandate account (${APP} #0): ${ss58}\nContract address: ${h160}`);
    process.exit(0);
  }

  client = createClient(getWsProvider(WS));
  const api = client.getUnsafeApi();
  const signer = await createSessionSigner(adapter, pub, { txExtVersion: 1 });
  const hub = flag("hub").toLowerCase();
  let ratio = null;
  const toPlanck = async (units) => units / (ratio ??= BigInt(await api.constants.Revive.NativeToEthRatio()));

  const read = async (fn, a) => {
    const data = encodeFunctionData({ abi: ABI, functionName: fn, args: a });
    const dry = await api.apis.ReviveApi.call(ss58, hub, 0n, undefined, undefined, hexToBytes(data));
    if (!dry.result.success || dry.result.value.flags & 1) throw new Error(`${fn}: the contract refused`);
    const out = dry.result.value.data;
    return decodeFunctionResult({ abi: ABI, functionName: fn, data: typeof out === "string" ? out : bytesToHex(out) });
  };
  const submit = async (tx, what) => {
    console.log(`Check your phone: ${what}.`);
    const bytes = await tx.create(signer);
    const res = await client.submit(bytes);
    if (!res.ok) throw new Error(`the chain rejected it (${JSON.stringify(res.dispatchError, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 160)})`);
  };
  const send = async (fn, a, what) => {
    const original = await api.query.Revive.OriginalAccount.getValue(h160);
    if (!original) await submit(api.tx.Revive.map_account(), "sign once to give your Mandate account a contract address");
    const data = encodeFunctionData({ abi: ABI, functionName: fn, args: a });
    const dry = await api.apis.ReviveApi.call(ss58, hub, 0n, undefined, undefined, hexToBytes(data));
    if (!dry.result.success || dry.result.value.flags & 1) throw new Error(`the contract refused ${fn}`);
    const w = dry.weight_required ?? dry.gas_required;
    await submit(api.tx.Revive.call({
      dest: hub, value: 0n,
      weight_limit: { ref_time: BigInt(w.ref_time) * 2n, proof_size: BigInt(w.proof_size) * 2n },
      storage_deposit_limit: dry.storage_deposit?.type === "Charge" ? BigInt(dry.storage_deposit.value) * 2n : 10_000_000_000n,
      data: hexToBytes(data),
    }), what);
  };

  if (cmd === "pair") {
    const out = await requestResourceAllocation(adapter, [{ tag: "SmartContractAllowance", value: { tag: "Index", value: 0 } }], { productId: APP });
    if (out[0] !== "Allocated") console.log(`The phone did not grant the fee allowance (${out[0]}). Actions will need PAS in ${ss58}.`);
    const code = flag("invite", "");
    if (code) {
      const [idStr, secret] = code.split(".");
      if (!/^\d+$/.test(idStr ?? "") || !/^[0-9a-f]{64}$/.test(secret ?? "")) throw new Error("--invite must be the code `mandated phone invite` printed");
      const id = BigInt(idStr);
      const digest = await read("phoneInviteDigest", [id, h160]);
      const sig = await privateKeyToAccount(`0x${secret}`).signMessage({ message: { raw: digest } });
      await send("acceptPhone", [id, sig], `sign to link your phone to mandate #${id}`);
      console.log(`Linked. Your phone's Mandate account ${ss58} can now approve, decline, pause and revoke mandate #${id}.`);
    } else {
      console.log(`Paired. Your phone's Mandate account is ${ss58}.`);
    }
  } else if (cmd === "approvals") {
    const id = BigInt(flag("mandate"));
    if (!(await read("isPhone", [id, h160]))) throw new Error(`your phone isn't linked to mandate #${id}; run \`mandated phone invite\` on the owner's computer, then \`mandate-phone pair --invite <code>\``);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    console.log(`Watching mandate #${id}. Requests show up here; Ctrl-C to stop.`);
    let asked = 0n;
    for (;;) {
      const [number, target, value, dataHash, deadline, state] = await read("approvalRequestOf", [id]);
      if (STATES[state] === "open" && number !== asked) {
        asked = number;
        const words = `pay ${pas(await toPlanck(value))} to ${target.toLowerCase()}${dataHash === EMPTY ? "" : " with a contract call"}`;
        let a;
        try {
          a = (await rl.question(`\nYour agent wants to ${words}.\nRequest Nº ${number}, answer by ${clock(deadline)}. Approve? [y = approve, n = decline, Enter = leave it] `)).trim().toLowerCase();
        } catch {
          throw new Error("there's no keyboard to answer from (input was closed). Run `mandate-phone approvals` in a terminal.");
        }
        try {
          if (a === "y") { await send("approveRequest", [id, number], `sign to approve request Nº ${number}`); console.log("Approved. The agent pays it on its next check."); }
          else if (a === "n") { await send("declineRequest", [id, number], `sign to decline request Nº ${number}`); console.log("Declined. Nothing is paid."); }
          else console.log("Left open. It expires by itself if nobody answers.");
        } catch (e) {
          console.log(`That didn't go through: ${String(e?.message ?? e)}`);
          asked = 0n; // ask again on the next check
        }
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
  } else if (cmd === "pause") {
    const id = BigInt(flag("mandate"));
    await send("pause", [id], `sign to pause mandate #${id}`);
    console.log(`Paused. The agent stops at its next check; only the owner's computer can let it continue.`);
  } else if (cmd === "revoke") {
    const id = BigInt(flag("mandate"));
    if (!args.includes("--yes")) {
      console.error("Revoking ends the mandate for good and sends the money left in it back to the owner. Add --yes to go ahead.");
      process.exit(2);
    }
    await send("revoke", [id], `sign to revoke mandate #${id}`);
    console.log("Revoked. The money left in it went back to the owner.");
  } else {
    console.log(HELP);
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`mandate-phone: ${String(e?.message ?? e)}`);
  process.exitCode = 1;
} finally {
  client?.destroy();
  await adapter.destroy();
}
