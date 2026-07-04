/**
 * mandated up — the agent main loop (M1 shape: the leash before the brain).
 *
 * Every tick: watchdog (is the mandate alive? halt within one poll of
 * revoke) → plan (scripted DCA planner until the LLM adapters land) →
 * policy gate (canExecute dry-run: forbidden/approval/auto) → execute
 * on-chain through MandateHub → receipt (WAL first, then the record) →
 * confirm txHash. Refusals produce receipts too. Clean shutdown forces a
 * checkpoint and anchors it on-chain via the session key.
 */
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import {
  hashBody,
  ZERO_HASH,
  type Hex32,
  type Manifest,
  type Receipt,
  type ReceiptAnn,
} from "@mandate/core";
import type { Hex } from "viem";
import { Wal } from "./attestor/wal.js";
import { Attestor, type AnnouncementPublisher } from "./attestor/attestor.js";
import { buildCheckpoint } from "./checkpointer/checkpointer.js";
import { createHubClient } from "./executor/hub.js";

export interface UpOptions {
  ws: string;
  hub: Hex;
  mandateId: bigint;
  suri: string;
  manifestPath: string;
  recordDir: string;
  /** WAL holds commitment salts + raw io — NEVER inside the public record */
  walDir: string;
  target: Hex;
  valuePlanck: bigint;
  intervalMs: number;
  maxActions: number; // 0 = until revoked
  devSeal: boolean;
}

export async function up(o: UpOptions): Promise<void> {
  await cryptoWaitReady();
  const pair = new Keyring({ type: "sr25519" }).addFromUri(o.suri);
  const manifest = JSON.parse(readFileSync(o.manifestPath, "utf8")) as Manifest;
  mkdirSync(o.recordDir, { recursive: true });

  // the public record: receipts + announcements, appended as they happen
  const receiptsPath = join(o.recordDir, "receipts.jsonl");
  const annsPath = join(o.recordDir, "anns.jsonl");
  writeFileSync(receiptsPath, "");
  writeFileSync(annsPath, "");
  writeFileSync(join(o.recordDir, "manifest.json"), JSON.stringify(manifest));
  const receipts: Receipt[] = [];
  const record: AnnouncementPublisher = {
    async announce(ann: ReceiptAnn) {
      appendFileSync(annsPath, JSON.stringify(ann) + "\n");
    },
  };

  mkdirSync(o.walDir, { recursive: true });
  const wal = new Wal(join(o.walDir, "mandate.wal"));
  const attestor = new Attestor(wal, record, {
    agentPair: pair,
    mandate: { hub: o.hub, id: String(o.mandateId) },
    model: { provider: manifest.model.provider, id: manifest.model.id, weightsHash: manifest.model.weightsHash, mode: manifest.model.mode },
    policyHash: hashBody(manifest),
    auth: { mode: "key", proof: null, ringLocation: null },
  });
  const emit = async (input: Parameters<Attestor["emit"]>[0]) => {
    const r = await attestor.emit(input);
    receipts.push(r);
    appendFileSync(receiptsPath, JSON.stringify(r) + "\n");
    return r;
  };

  const hub = createHubClient(o.ws, o.hub, pair, { devSeal: o.devSeal });
  console.log(`mandated: session ${pair.address}`);
  console.log(`mandated: mandate #${o.mandateId} on ${o.hub} via ${o.ws}`);
  console.log(`mandated: record → ${o.recordDir}`);

  const pas = (v: bigint) => `${v / 10_000_000_000n}.${((v % 10_000_000_000n) / 100_000_000n).toString().padStart(2, "0")} PAS`;
  let acted = 0;
  let halted: string | null = null;

  while (halted === null && (o.maxActions === 0 || acted < o.maxActions)) {
    // ---- watchdog: the kill switches win before anything else happens
    if (!(await hub.isLive(o.mandateId))) {
      halted = "mandate no longer live (paused, revoked, or expired) — halting";
      break;
    }

    // ---- planner (scripted DCA until the model adapters land)
    // note: intents are JCS-committed, so all numerics are strings (§4.5)
    const intent = { target: o.target, value: String(o.valuePlanck), memo: "scheduled purchase" };

    // ---- policy gate: ask the chain which band this falls in
    const { band, reason } = await hub.canExecute(o.mandateId, o.target, o.valuePlanck);
    if (band === 0) {
      console.log(`mandated: REFUSED (forbidden): ${reason}`);
      await emit({
        action: { kind: "transfer", chain: "paseo-asset-hub", target: intent.target, valuePlanck: String(intent.value), callHash: null, txHash: null },
        approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
        input: intent,
        output: { refused: reason },
        outputPublic: `refused: ${reason}`,
      });
      acted++;
      continue;
    }
    if (band === 1) {
      console.log(`mandated: needs owner approval (${reason}) — approvals flow lands with M3, skipping`);
      await emit({
        action: { kind: "transfer", chain: "paseo-asset-hub", target: intent.target, valuePlanck: String(intent.value), callHash: null, txHash: null },
        approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
        input: intent,
        output: { refused: "approval required; approvals round-trip not wired yet" },
        outputPublic: "refused: needs your approval — approval flow not wired yet",
      });
      acted++;
      continue;
    }

    // ---- execute on-chain, receipt BEFORE finality, then confirm
    const receipt = await emit({
      action: { kind: "transfer", chain: "paseo-asset-hub", target: intent.target, valuePlanck: String(intent.value), callHash: null, txHash: null },
      approval: { band: "auto", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
      input: intent,
      output: { submitted: true },
      outputPublic: null,
    });
    try {
      const { txHash } = await hub.execute(o.mandateId, o.target, o.valuePlanck);
      console.log(`mandated: sent ${pas(o.valuePlanck)} to ${intent.target} (receipt #${receipt.seq}, tx ${txHash.slice(0, 14)}…)`);
      await emit(await confirmInput(receipt.seq, txHash as Hex32));
    } catch (e) {
      // a kill switch can land between the gate and the execution — that's
      // the point of having four of them. Check, record, and act.
      const live = await hub.isLive(o.mandateId).catch(() => false);
      const why = live ? `execution failed: ${String(e).slice(0, 100)}` : "owner pulled a kill switch mid-action — the chain refused the payment";
      console.log(`mandated: ${why}`);
      await emit({
        action: { kind: "heartbeat", chain: "local", target: null, valuePlanck: null, callHash: null, txHash: null },
        approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
        input: { failed: { seq: receipt.seq } },
        output: { failed: why },
        outputPublic: `payment Nº ${receipt.seq.padStart(4, "0")} did not land: ${why}`,
      });
      if (!live) {
        halted = "mandate no longer live — halting";
        break;
      }
    }
    acted++;

    await new Promise((r) => setTimeout(r, o.intervalMs));
  }

  // ---- clean shutdown: terminal receipt + forced checkpoint, anchored on-chain
  if (halted) console.log(`mandated: ${halted}`);
  const finalReceipt = await emit({
    action: { kind: "heartbeat", chain: "local", target: null, valuePlanck: null, callHash: null, txHash: null },
    approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
    input: { halt: halted ?? "run complete" },
    output: { halt: halted ?? "run complete" },
    outputPublic: halted ?? "run complete — clean shutdown",
  });

  const cp = buildCheckpoint(
    receipts,
    // this run's range: earlier ranges were checkpointed by earlier runs
    { lastCheckpointedSeq: String(BigInt(receipts[0].seq) - 1n), lastCheckpointAt: 0, prevRoot: ZERO_HASH },
    pair,
    { hub: o.hub, id: String(o.mandateId) },
    Date.now()
  );
  writeFileSync(join(o.recordDir, "checkpoint.json"), JSON.stringify(cp));
  try {
    // checkpoint() goes through the session key directly — never execute():
    // it must work even when spending is exhausted or the mandate is dead
    await hub.checkpoint(o.mandateId, cp.root as Hex, BigInt(cp.fromSeq), BigInt(cp.toSeq));
    console.log(`mandated: checkpoint ${cp.fromSeq}..${cp.toSeq} anchored on-chain (root ${cp.root.slice(0, 14)}…)`);
  } catch (e) {
    console.log(`mandated: checkpoint anchor failed (${String(e).slice(0, 80)}) — root is in the record`);
  }
  console.log(`mandated: ${receipts.length} receipts (final #${finalReceipt.seq}) — record complete`);
  wal.close();
  hub.destroy();
}

async function confirmInput(seq: string, txHash: Hex32): Promise<Parameters<Attestor["emit"]>[0]> {
  const confirms = { confirms: { seq, txHash } };
  return {
    action: { kind: "heartbeat", chain: "local", target: null, valuePlanck: null, callHash: null, txHash: null },
    approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
    input: confirms,
    output: confirms,
    outputPublic: JSON.stringify(confirms),
  };
}
