/**
 * mandated up — the agent main loop (M1 shape: the leash before the brain).
 *
 * Every tick: watchdog (is the mandate alive?) → plan (scripted DCA planner
 * until the LLM adapters land) → policy gate (canExecute dry-run:
 * forbidden/approval/auto) → execute on-chain → receipt (WAL first) → confirm.
 * Refusals produce receipts too. Periodic checkpoints anchor the stream; a
 * clean shutdown (any exit path, Ctrl-C and SIGTERM included) writes a closing
 * receipt and forces a final checkpoint.
 *
 * Output is one line per event: a plain sentence by default, one JSON object
 * per line with --json.
 *
 * Failure discipline (audit-hardened): a chain-unreachable error is NEVER
 * read as "mandate dead" or "owner stopped it" — it's transient, so the loop
 * backs off and retries. Only a decoded not-live result halts, and only a
 * decoded not-live result after an execute failure is recorded as a kill.
 */
import { existsSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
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
import { buildCheckpoint, shouldCheckpoint, type CheckpointerState } from "./checkpointer/checkpointer.js";
import { createHubClient, TransportError } from "./executor/hub.js";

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
  /** one JSON object per line on stdout instead of sentences */
  json?: boolean;
}

const isTransient = (e: unknown) => e instanceof TransportError || (e as { transient?: boolean })?.transient === true;

export async function up(o: UpOptions): Promise<void> {
  /** Each event is reported twice over: `say` for a person, `event` for a
   *  program. Exactly one of them prints, depending on --json. Numbers go out
   *  as strings, like every number in the protocol. */
  const say = (sentence: string) => {
    if (!o.json) console.log(`mandated: ${sentence}`);
  };
  const event = (name: string, fields: Record<string, unknown> = {}) => {
    if (o.json) console.log(JSON.stringify({ event: name, ...fields }, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
  };

  // Ctrl-C and SIGTERM end the run the way a kill switch does: the loop stops
  // at its next step, never in the middle of a payment, and the closing receipt
  // and final checkpoint below are still written. A second signal gives up.
  let stopSignal = null as NodeJS.Signals | null; // set from a signal handler, so not narrowed here
  let wake: (() => void) | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopSignal) return resolve();
      const done = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      wake = done;
    });
  const onSignal = (sig: NodeJS.Signals) => {
    if (stopSignal) process.exit(130);
    stopSignal = sig;
    wake?.();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  await cryptoWaitReady();
  const pair = new Keyring({ type: "sr25519" }).addFromUri(o.suri);
  const manifest = JSON.parse(readFileSync(o.manifestPath, "utf8")) as Manifest;
  mkdirSync(o.recordDir, { recursive: true });
  mkdirSync(o.walDir, { recursive: true });

  const receiptsPath = join(o.recordDir, "receipts.jsonl");
  const annsPath = join(o.recordDir, "anns.jsonl");
  const cpStatePath = join(o.walDir, "checkpoint-state.json");
  const record: AnnouncementPublisher = {
    async announce(ann: ReceiptAnn) {
      appendFileSync(annsPath, JSON.stringify(ann) + "\n");
    },
  };

  const wal = new Wal(join(o.walDir, "mandate.wal"));
  const attestor = new Attestor(wal, record, {
    agentPair: pair,
    mandate: { hub: o.hub, id: String(o.mandateId) },
    model: { provider: manifest.model.provider, id: manifest.model.id, weightsHash: manifest.model.weightsHash, mode: manifest.model.mode },
    policyHash: hashBody(manifest),
    auth: { mode: "key", proof: null, ringLocation: null },
  });

  // Resume vs fresh (audit D3): the WAL and the record are one unit. If the WAL
  // already holds records, we're resuming — keep the existing record files,
  // reload the receipts so the hash chain and checkpoint ranges stay correct,
  // and republish anything the last run wrote but never announced. Only a fresh
  // (empty) WAL truncates the record.
  const resuming = wal.all().length > 0;
  const receipts: Receipt[] = [];
  let cpState: CheckpointerState = { lastCheckpointedSeq: "0", lastCheckpointAt: Date.now(), prevRoot: ZERO_HASH };
  if (resuming) {
    if (existsSync(receiptsPath)) {
      for (const line of readFileSync(receiptsPath, "utf8").split("\n")) {
        if (line.trim()) receipts.push(JSON.parse(line) as Receipt);
      }
    }
    if (existsSync(cpStatePath)) cpState = JSON.parse(readFileSync(cpStatePath, "utf8"));
    const replayed = await attestor.recover();
    say(`resuming — ${receipts.length} receipts on file, ${replayed} republished from WAL`);
    event("resumed", { receipts: receipts.length, republished: replayed });
  } else {
    writeFileSync(receiptsPath, "");
    writeFileSync(annsPath, "");
  }
  writeFileSync(join(o.recordDir, "manifest.json"), JSON.stringify(manifest));

  const emit = async (input: Parameters<Attestor["emit"]>[0]) => {
    const r = await attestor.emit(input);
    receipts.push(r);
    appendFileSync(receiptsPath, JSON.stringify(r) + "\n");
    return r;
  };

  const hub = createHubClient(o.ws, o.hub, pair, { devSeal: o.devSeal });
  say(`session ${pair.address}`);
  say(`mandate #${o.mandateId} on ${o.hub} via ${o.ws}`);
  say(`record → ${o.recordDir}`);
  event("started", { session: pair.address, mandate: o.mandateId, hub: o.hub, ws: o.ws, record: o.recordDir });

  const pas = (v: bigint) => `${v / 10_000_000_000n}.${((v % 10_000_000_000n) / 100_000_000n).toString().padStart(2, "0")} PAS`;

  /** Build + anchor a checkpoint over receipts not yet checkpointed. The anchor
   *  goes through the session key directly (never execute()): it must work even
   *  when spending is exhausted or the mandate is dead. */
  async function checkpointNow(): Promise<void> {
    const pending = receipts.filter((r) => BigInt(r.seq) > BigInt(cpState.lastCheckpointedSeq));
    if (pending.length === 0) return;
    const cp = buildCheckpoint(pending, cpState, pair, { hub: o.hub, id: String(o.mandateId) }, Date.now());
    try {
      await hub.checkpoint(o.mandateId, cp.root as Hex, BigInt(cp.fromSeq), BigInt(cp.toSeq));
      say(`checkpoint ${cp.fromSeq}..${cp.toSeq} anchored (root ${cp.root.slice(0, 14)}…)`);
      event("checkpoint", { fromSeq: cp.fromSeq, toSeq: cp.toSeq, root: cp.root, anchored: true });
    } catch (e) {
      if (isTransient(e)) say(`checkpoint deferred (chain unreachable) — root is in the record`);
      else say(`checkpoint anchor failed (${String(e).slice(0, 80)}) — root is in the record`);
      event("checkpoint", { fromSeq: cp.fromSeq, toSeq: cp.toSeq, root: cp.root, anchored: false, reason: isTransient(e) ? "chain unreachable" : String(e).slice(0, 200) });
    }
    cpState = { lastCheckpointedSeq: cp.toSeq, lastCheckpointAt: Date.now(), prevRoot: cp.root };
    writeFileSync(cpStatePath, JSON.stringify(cpState));
    writeFileSync(join(o.recordDir, "checkpoint.json"), JSON.stringify(cp));
  }

  let acted = 0;
  let halted: string | null = null;
  let backoffMs = o.intervalMs;

  try {
    while (halted === null && stopSignal === null && (o.maxActions === 0 || acted < o.maxActions)) {
      // ---- watchdog: kill switches win, but an unreachable chain is transient
      let live: boolean;
      try {
        live = await hub.isLive(o.mandateId);
      } catch (e) {
        if (isTransient(e)) {
          say(`chain unreachable, retrying in ${Math.round(backoffMs / 1000)}s…`);
          event("chain_unreachable", { retryInMs: backoffMs });
          await sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, 60_000);
          continue;
        }
        throw e;
      }
      backoffMs = o.intervalMs;
      if (!live) {
        halted = "mandate no longer live (paused, revoked, or expired) — halting";
        break;
      }

      // ---- planner (scripted DCA until the model adapters land)
      const intent = { target: o.target, value: String(o.valuePlanck), memo: "scheduled purchase" };

      // ---- policy gate
      let band: number, reason: string;
      try {
        ({ band, reason } = await hub.canExecute(o.mandateId, o.target, o.valuePlanck));
      } catch (e) {
        if (isTransient(e)) {
          await sleep(backoffMs);
          continue;
        }
        throw e;
      }

      if (band === 0) {
        say(`REFUSED (forbidden): ${reason}`);
        const refusal = await emit(refusalReceipt(intent, `refused: ${reason}`));
        event("refused", { seq: refusal.seq, band: "forbidden", reason, target: intent.target, valuePlanck: intent.value });
        acted++;
        await sleep(o.intervalMs);
        continue;
      }
      if (band === 1) {
        say(`needs owner approval (${reason}) — approvals flow lands with M3, skipping`);
        const refusal = await emit(refusalReceipt(intent, "refused: needs your approval — approval flow not wired yet"));
        event("refused", { seq: refusal.seq, band: "approval", reason, target: intent.target, valuePlanck: intent.value });
        acted++;
        await sleep(o.intervalMs);
        continue;
      }

      // ---- execute: receipt BEFORE finality, then confirm
      const receipt = await emit({
        action: { kind: "transfer", chain: "paseo-asset-hub", target: intent.target, valuePlanck: intent.value, callHash: null, txHash: null },
        approval: { band: "auto", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
        input: intent,
        output: { submitting: true }, // intent, not outcome (audit D10)
        outputPublic: null,
      });
      try {
        const { txHash } = await hub.execute(o.mandateId, o.target, o.valuePlanck);
        say(`sent ${pas(o.valuePlanck)} to ${intent.target} (receipt #${receipt.seq}, tx ${txHash.slice(0, 14)}…)`);
        event("payment", { seq: receipt.seq, target: intent.target, valuePlanck: intent.value, txHash });
        await emit(await confirmInput(receipt.seq, txHash as Hex32));
      } catch (e) {
        if (isTransient(e)) {
          say(`chain unreachable during payment #${receipt.seq} — will retry, not recorded as failed`);
          event("payment_not_submitted", { seq: receipt.seq, reason: "chain unreachable" });
          await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} could not be submitted — chain unreachable, retrying`));
          await sleep(backoffMs);
          continue;
        }
        // Non-transient failure. Only claim a kill if we can CONFIRM not-live.
        let stillLive: boolean | null;
        try {
          stillLive = await hub.isLive(o.mandateId);
        } catch {
          stillLive = null; // unknown — do not assert a kill
        }
        if (stillLive === false) {
          say("owner pulled a kill switch mid-action — the chain refused the payment");
          event("payment_stopped", { seq: receipt.seq, reason: "the owner's kill switch took effect mid-action" });
          await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} stopped: the owner's kill switch took effect mid-action`, "stopped"));
          halted = "mandate no longer live — halting";
          break;
        }
        say(`payment #${receipt.seq} failed: ${String(e).slice(0, 100)}`);
        event("payment_failed", { seq: receipt.seq, error: String(e).slice(0, 200) });
        await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} did not land: ${String(e).slice(0, 100)}`));
      }
      acted++;

      // ---- periodic checkpoint (audit D8: cadence now runs in the loop)
      if (shouldCheckpoint(cpState, receipts[receipts.length - 1].seq, Date.now())) await checkpointNow();

      await sleep(o.intervalMs);
    }
  } finally {
    // audit D6: terminal receipt + final checkpoint ALWAYS run, on any exit.
    const ending = halted ?? (stopSignal ? `stopped by the operator (${stopSignal}) — clean shutdown` : "run complete — clean shutdown");
    if (halted || stopSignal) say(ending);
    event("stopping", { reason: ending });
    try {
      const finalReceipt = await emit(noteReceipt(ending));
      await checkpointNow();
      say(`${receipts.length} receipts (final #${finalReceipt.seq}) — record complete`);
      event("finished", { receipts: receipts.length, finalSeq: finalReceipt.seq });
    } catch (e) {
      console.error(`mandated: shutdown record incomplete: ${String(e).slice(0, 120)}`);
    }
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    wal.close();
    hub.destroy();
  }
}

function refusalReceipt(intent: { target: Hex; value: string }, memo: string): Parameters<Attestor["emit"]>[0] {
  return {
    action: { kind: "transfer", chain: "paseo-asset-hub", target: intent.target, valuePlanck: intent.value, callHash: null, txHash: null },
    approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
    input: intent,
    output: { refused: memo },
    outputPublic: memo,
  };
}

function noteReceipt(memo: string, _kind = "note"): Parameters<Attestor["emit"]>[0] {
  return {
    action: { kind: "heartbeat", chain: "local", target: null, valuePlanck: null, callHash: null, txHash: null },
    approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
    input: { note: memo },
    output: { note: memo },
    outputPublic: memo,
  };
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
