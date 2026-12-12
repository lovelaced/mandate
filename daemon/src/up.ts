/**
 * mandated up — the agent main loop (M1 shape: the leash before the brain).
 *
 * Every tick: watchdog (is the mandate alive?) → plan (scripted DCA planner
 * until the LLM adapters land) → policy gate (canExecute dry-run:
 * forbidden/approval/auto) → execute on-chain → receipt (WAL first) → confirm.
 * A payment in the approval band opens a request on the contract and waits
 * for the owner's answer (from a linked phone or the owner key): approved, it
 * pays; declined or unanswered within the window, it records a refusal.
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
  /** how long a request for approval stays open, in seconds (contract maximum 3600) */
  approvalWaitSecs?: number;
}

/** keccak256 of empty call data: a plain payment */
const EMPTY_DATA_HASH = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";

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
    say(`resuming: ${receipts.length} receipts on file, ${replayed} sent again from the agent's private log`);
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
      if (isTransient(e)) say(`couldn't reach the chain to store this checkpoint; its fingerprint is in the record`);
      else say(`couldn't store this checkpoint in the contract (${String(e).slice(0, 80)}); its fingerprint is in the record`);
      event("checkpoint", { fromSeq: cp.fromSeq, toSeq: cp.toSeq, root: cp.root, anchored: false, reason: isTransient(e) ? "chain unreachable" : String(e).slice(0, 200) });
    }
    cpState = { lastCheckpointedSeq: cp.toSeq, lastCheckpointAt: Date.now(), prevRoot: cp.root };
    writeFileSync(cpStatePath, JSON.stringify(cpState));
    writeFileSync(join(o.recordDir, "checkpoint.json"), JSON.stringify(cp));
  }

  /** The approval band: open a request (or pick up one a previous run left
   *  open), wait for the answer, and say what happened. Never pays here. */
  const APPROVAL_POLL_MS = 3_000;
  const approvalWait = BigInt(Math.min(Math.max(o.approvalWaitSecs ?? 600, 1), 3600));
  const nº = (n: bigint | string) => `Nº ${String(n)}`; // as the phone shows it
  const utc = (unixSec: bigint) => new Date(Number(unixSec) * 1000).toISOString().slice(11, 16) + " UTC";
  async function askOwner(intent: { target: Hex; value: string }): Promise<
    | { outcome: "approved"; number: bigint; hash: Hex }
    | { outcome: "declined" | "expired" | "cancelled" | "stopped" | "halted"; number: bigint; wasApproved?: boolean }
  > {
    const value = BigInt(intent.value);
    let req = await hub.approvalRequestOf(o.mandateId);
    const same = req.target === intent.target.toLowerCase() && req.value === value && req.dataHash === EMPTY_DATA_HASH;
    if ((req.state === "open" || req.state === "approved") && !same) {
      // left by an earlier run for other terms; it is ours to withdraw
      await hub.withdrawRequest(o.mandateId);
      req = await hub.approvalRequestOf(o.mandateId);
    }
    if (!((req.state === "open" || req.state === "approved") && same)) {
      await hub.requestApproval(o.mandateId, intent.target, value, "0x", approvalWait);
      req = await hub.approvalRequestOf(o.mandateId);
      const asked = await emit(noteReceipt(`approval request ${nº(req.number)}: pay ${pas(value)} to ${intent.target}, waiting for the owner until ${utc(req.deadline)}`));
      say(`asked the owner to approve ${pas(value)} to ${intent.target} (request ${nº(req.number)}, open until ${utc(req.deadline)}). Answer from your phone or with \`mandated approve --mandate ${o.mandateId}\``);
      event("approval_requested", { seq: asked.seq, number: req.number, target: intent.target, valuePlanck: intent.value, deadline: req.deadline, requestHash: req.hash });
    } else {
      say(`picking up request ${nº(req.number)}, still ${req.state}`);
    }
    // The chain's clock only moves with blocks (and on a local fork, only with
    // transactions), so the wait is also measured on this machine's clock.
    const giveUpAt = Date.now() + Number(approvalWait) * 1000 + 2 * APPROVAL_POLL_MS;
    while (true) {
      if (req.state === "approved") return { outcome: "approved", number: req.number, hash: req.hash };
      if (req.state === "declined") return { outcome: "declined", number: req.number };
      if (req.state === "expired") return { outcome: "expired", number: req.number, wasApproved: req.payBy > 0n };
      if (req.state === "cancelled" || req.state === "paid" || req.state === "none") return { outcome: "cancelled", number: req.number };
      if (stopSignal) return { outcome: "stopped", number: req.number }; // left open; it expires by itself
      if (Date.now() > giveUpAt) {
        await hub.withdrawRequest(o.mandateId).catch(() => undefined);
        const last = await hub.approvalRequestOf(o.mandateId);
        if (last.state === "approved") return { outcome: "approved", number: last.number, hash: last.hash };
        return { outcome: "expired", number: req.number };
      }
      await sleep(APPROVAL_POLL_MS);
      try {
        req = await hub.approvalRequestOf(o.mandateId);
        // A pause or revoke from the owner's phone ends the wait now, not when
        // the request runs out.
        if (req.state === "open" && !(await hub.isLive(o.mandateId))) {
          await hub.withdrawRequest(o.mandateId).catch(() => undefined);
          return { outcome: "halted", number: req.number };
        }
      } catch (e) {
        if (!isTransient(e)) throw e; // unreachable chain: keep waiting
      }
    }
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
        halted = "the mandate isn't live anymore (paused, revoked, or expired), so the agent stopped";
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
      let approved: { number: bigint; hash: Hex } | null = null;
      if (band === 1) {
        let answer: Awaited<ReturnType<typeof askOwner>>;
        try {
          answer = await askOwner(intent);
        } catch (e) {
          if (isTransient(e)) {
            await sleep(backoffMs);
            continue;
          }
          say(`could not ask for approval: ${String(e).slice(0, 100)}`);
          const refusal = await emit(refusalReceipt(intent, `refused: could not ask the owner (${String(e).slice(0, 80)})`));
          event("refused", { seq: refusal.seq, band: "approval", reason: String(e).slice(0, 200), target: intent.target, valuePlanck: intent.value });
          acted++;
          await sleep(o.intervalMs);
          continue;
        }
        if (answer.outcome === "stopped") continue; // the loop ends; the request expires by itself
        if (answer.outcome === "halted") {
          halted = "the mandate isn't live anymore (paused or revoked), so the agent stopped";
          break;
        }
        if (answer.outcome !== "approved") {
          const why = {
            declined: `the owner declined request ${nº(answer.number)}`,
            expired: answer.wasApproved
              ? `request ${nº(answer.number)} was approved but its time to pay ran out`
              : `no answer to request ${nº(answer.number)} in time`,
            cancelled: `request ${nº(answer.number)} was cancelled`,
          }[answer.outcome];
          say(`REFUSED (approval): ${why}`);
          const refusal = await emit(refusalReceipt(intent, `refused: ${why}`));
          event(`approval_${answer.outcome}`, { seq: refusal.seq, number: answer.number, target: intent.target, valuePlanck: intent.value });
          acted++;
          await sleep(o.intervalMs);
          continue;
        }
        approved = { number: answer.number, hash: answer.hash };
        event("approval_approved", { number: answer.number, requestHash: answer.hash });
        say(`request ${nº(answer.number)} approved`);
      }

      // ---- execute: receipt BEFORE finality, then confirm
      const receipt = await emit({
        action: { kind: "transfer", chain: "paseo-asset-hub", target: intent.target, valuePlanck: intent.value, callHash: null, txHash: null },
        approval: approved
          ? { band: "approved", intentHash: approved.hash.toLowerCase() as Hex32, ownerSig: null, nonce: String(approved.number), approvedAt: String(Date.now()) }
          : { band: "auto", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
        input: intent,
        output: { submitting: true }, // intent, not outcome (audit D10)
        outputPublic: null,
      });
      try {
        const { txHash } = approved ? await hub.executeApproved(o.mandateId, "0x") : await hub.execute(o.mandateId, o.target, o.valuePlanck);
        say(`sent ${pas(o.valuePlanck)} to ${intent.target} (receipt #${receipt.seq}, tx ${txHash.slice(0, 14)}…)`);
        event("payment", { seq: receipt.seq, target: intent.target, valuePlanck: intent.value, txHash });
        await emit(await confirmInput(receipt.seq, txHash as Hex32));
      } catch (e) {
        if (isTransient(e)) {
          say(`couldn't reach the chain during payment #${receipt.seq}. Trying again; it isn't recorded as failed`);
          event("payment_not_submitted", { seq: receipt.seq, reason: "chain unreachable" });
          await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} could not be submitted: the chain was unreachable, trying again`));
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
          say("the owner stopped the agent mid-payment, and the chain refused the payment");
          event("payment_stopped", { seq: receipt.seq, reason: "the owner's kill switch took effect mid-action" });
          await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} stopped: the owner's kill switch took effect mid-action`, "stopped"));
          halted = "the mandate isn't live anymore (paused or revoked), so the agent stopped";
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
    const ending = halted ?? (stopSignal ? `stopped by the operator (${stopSignal}), shut down cleanly` : "run complete, shut down cleanly");
    if (halted || stopSignal) say(ending);
    event("stopping", { reason: ending });
    try {
      const finalReceipt = await emit(noteReceipt(ending));
      await checkpointNow();
      say(`${receipts.length} receipts, the last is #${finalReceipt.seq}. The record is complete.`);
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
