/**
 * The agent's hands: one payment attempt, start to finish, with its receipts.
 *
 * `mandated up` (the scripted loop) and `mandated chat` (the AI) both pay
 * through here, so they share the same discipline: the contract's dry run
 * decides the band, the approval band opens a request on the contract and
 * pays only after the owner's answer, every outcome writes a receipt, and an
 * unreachable chain is never read as a refusal or a kill.
 *
 * Opening the record also handles resume: if the private log (WAL) already
 * holds receipts, the record files are kept and the hash chain continues.
 */
import { existsSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import type { KeyringPair } from "@polkadot/keyring/types";
import { hashBody, ZERO_HASH, type Hex32, type Manifest, type Receipt, type ReceiptAnn } from "@mandate/core";
import { keccak256, type Hex } from "viem";
import { Wal } from "../attestor/wal.js";
import { Attestor, type AnnouncementPublisher } from "../attestor/attestor.js";
import { buildCheckpoint, shouldCheckpoint, type CheckpointerState } from "../checkpointer/checkpointer.js";
import { createHubClient, TransportError, type HubClient, type ApprovalRequest } from "./hub.js";
import { formatAmount } from "../cli/amount.js";

export interface AgentOptions {
  ws: string;
  hub: Hex;
  mandateId: bigint;
  suri: string;
  manifestPath: string;
  recordDir: string;
  /** WAL holds commitment salts + raw io: NEVER inside the public record */
  walDir: string;
  devSeal: boolean;
  /** how long a request for approval stays open, in seconds (contract maximum 3600) */
  approvalWaitSecs?: number;
  /** a sentence for a person */
  say: (sentence: string) => void;
  /** a machine-readable event */
  event: (name: string, fields?: Record<string, unknown>) => void;
  /** an interruptible sleep (wakes early on stop) */
  sleep: (ms: number) => Promise<void>;
  /** true once the operator asked to stop */
  stopped: () => boolean;
}

export interface Intent {
  target: Hex;
  /** planck, as a decimal string (the protocol's number format) */
  value: string;
  /** why: "scheduled purchase", or the model's one-line reason */
  memo: string;
  /** call data for the target (a shop's order call); omitted or "0x" for a plain payment */
  data?: Hex;
  [k: string]: unknown;
}

export type PayOutcome =
  | { kind: "paid"; seq: string; txHash: Hex; requestNumber: bigint | null }
  | { kind: "refused"; seq: string; band: "forbidden" | "approval"; reason: string; requestNumber: bigint | null }
  | { kind: "asked"; number: bigint; deadline: bigint }
  | { kind: "busy"; number: bigint; deadline: bigint }
  | { kind: "halted"; reason: string }
  | { kind: "transient" }
  | { kind: "stopped" }
  | { kind: "failed"; seq: string; error: string };

export interface PayOptions {
  /** wait for the owner's answer in the approval band (the scripted loop does; the chat agent doesn't) */
  wait: boolean;
  /** an open request for other terms: withdraw it (the scripted loop's own leftovers) or refuse to ask (chat) */
  replaceOpen: boolean;
}

/** keccak256 of empty call data: a plain payment */
export const EMPTY_DATA_HASH = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";
export const isTransient = (e: unknown) => e instanceof TransportError || (e as { transient?: boolean })?.transient === true;
export const nº = (n: bigint | string) => `Nº ${String(n)}`; // as the phone shows it
export const utc = (unixSec: bigint) => new Date(Number(unixSec) * 1000).toISOString().slice(11, 16) + " UTC";
const HALTED = "the mandate isn't live anymore (paused or revoked), so the agent stopped";

export interface Agent {
  pair: KeyringPair;
  hub: HubClient;
  manifest: Manifest;
  receipts: Receipt[];
  /** one payment attempt, start to finish */
  pay(intent: Intent, opts: PayOptions): Promise<PayOutcome>;
  /** wait for the answer to an open request for these terms, then pay or refuse */
  settle(intent: Intent): Promise<PayOutcome>;
  /** write a plain note into the record */
  note(memo: string): Promise<Receipt>;
  /** the full terms of the last request this agent opened (call data included), so a later run can pay it */
  openIntent(): { number: string; intent: Intent } | null;
  checkpointIfDue(): Promise<void>;
  checkpointNow(): Promise<void>;
  /** closing receipt + final checkpoint + release everything */
  close(ending: string): Promise<void>;
}

export async function openAgent(o: AgentOptions): Promise<Agent> {
  const { say, event } = o;
  await cryptoWaitReady();
  const pair = new Keyring({ type: "sr25519" }).addFromUri(o.suri);
  const manifest = JSON.parse(readFileSync(o.manifestPath, "utf8")) as Manifest;
  mkdirSync(o.recordDir, { recursive: true });
  mkdirSync(o.walDir, { recursive: true });
  // One writer per record: a second agent on the same private log would fork
  // the receipt chain. The lock names the process that holds it.
  const lockPath = join(o.walDir, "agent.lock");
  if (existsSync(lockPath)) {
    const pid = Number(readFileSync(lockPath, "utf8").trim());
    let alive = false;
    try {
      if (pid > 0 && pid !== process.pid) {
        process.kill(pid, 0);
        alive = true;
      }
    } catch {
      alive = false; // a stale lock from a run that crashed
    }
    if (alive) throw new Error(`another mandated (process ${pid}) is already running this agent's record in ${o.walDir}. Stop it first.`);
  }
  writeFileSync(lockPath, String(process.pid));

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
  // already holds records, we're resuming: keep the existing record files,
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
  const pas = formatAmount;

  // Checkpoints chain locally (prevRoot) and anchor on-chain in order, so the
  // local state must agree with the chain's last anchor. It can drift when a
  // run stops between an anchor landing and the state being saved.
  try {
    const last = await hub.lastCheckpoint(o.mandateId);
    const chainTo = last ? last.toSeq : 0n;
    if (BigInt(cpState.lastCheckpointedSeq) !== chainTo && chainTo <= BigInt(receipts.length ? receipts[receipts.length - 1].seq : "0")) {
      say(`the contract's last checkpoint ends at receipt #${chainTo}; the next one picks up from there`);
      cpState = { lastCheckpointedSeq: String(chainTo), lastCheckpointAt: cpState.lastCheckpointAt, prevRoot: (last ? last.root : ZERO_HASH) as Hex32 };
      writeFileSync(cpStatePath, JSON.stringify(cpState));
    }
  } catch {
    // chain unreachable: keep the local state; the next anchor tells us if it's off
  }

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
      // Not anchored, so it doesn't count: the next checkpoint covers these receipts too.
      // Only the time moves on, so a failing chain isn't retried on every payment.
      cpState = { ...cpState, lastCheckpointAt: Date.now() };
      writeFileSync(cpStatePath, JSON.stringify(cpState));
      return;
    }
    cpState = { lastCheckpointedSeq: cp.toSeq, lastCheckpointAt: Date.now(), prevRoot: cp.root };
    writeFileSync(cpStatePath, JSON.stringify(cpState));
    writeFileSync(join(o.recordDir, "checkpoint.json"), JSON.stringify(cp));
  }

  const APPROVAL_POLL_MS = 3_000;
  const approvalWait = BigInt(Math.min(Math.max(o.approvalWaitSecs ?? 600, 1), 3600));
  const dataOf = (intent: Intent): Hex => (intent.data && intent.data !== "0x" ? intent.data : "0x");
  const sameTerms = (req: ApprovalRequest, intent: Intent) =>
    req.target === intent.target.toLowerCase() && req.value === BigInt(intent.value) && req.dataHash === keccak256(dataOf(intent));
  const isPending = (req: ApprovalRequest) => req.state === "open" || req.state === "approved";

  type Asked = { kind: "asked" | "busy"; req: ApprovalRequest };
  /** Open a request for these terms, or pick up one a previous run left open. */
  async function openRequest(intent: Intent, replaceOpen: boolean): Promise<Asked> {
    const value = BigInt(intent.value);
    let req = await hub.approvalRequestOf(o.mandateId);
    if (isPending(req) && !sameTerms(req, intent)) {
      if (!replaceOpen) return { kind: "busy", req };
      // left by an earlier run for other terms; it is ours to withdraw
      await hub.withdrawRequest(o.mandateId);
      req = await hub.approvalRequestOf(o.mandateId);
    }
    if (!(isPending(req) && sameTerms(req, intent))) {
      await hub.requestApproval(o.mandateId, intent.target, value, dataOf(intent), approvalWait);
      req = await hub.approvalRequestOf(o.mandateId);
      // The chain keeps only the call data's hash; keep the terms themselves so a
      // restarted agent can still pay what the owner approves.
      writeFileSync(join(o.walDir, "open-request.json"), JSON.stringify({ number: String(req.number), intent }));
      const asked = await emit(noteReceipt(`approval request ${nº(req.number)}: pay ${pas(value)} to ${intent.target}, waiting for the owner until ${utc(req.deadline)}`));
      say(`asked the owner to approve ${pas(value)} to ${intent.target} (request ${nº(req.number)}, open until ${utc(req.deadline)}). Answer from your phone or with \`mandated approve --mandate ${o.mandateId}\``);
      event("approval_requested", { seq: asked.seq, number: req.number, target: intent.target, valuePlanck: intent.value, deadline: req.deadline, requestHash: req.hash });
    } else {
      say(`picking up request ${nº(req.number)}, still ${req.state}`);
    }
    return { kind: "asked", req };
  }

  type Answer =
    | { outcome: "approved"; number: bigint; hash: Hex }
    | { outcome: "declined" | "expired" | "cancelled" | "stopped" | "halted"; number: bigint; wasApproved?: boolean };
  /** Wait for the owner's answer to `req`. Never pays here. */
  async function waitForAnswer(start: ApprovalRequest): Promise<Answer> {
    let req = start;
    // The chain's clock only moves with blocks (and on a local fork, only with
    // transactions), so the wait is also measured on this machine's clock.
    const giveUpAt = Date.now() + Number(approvalWait) * 1000 + 2 * APPROVAL_POLL_MS;
    while (true) {
      if (req.state === "approved") return { outcome: "approved", number: req.number, hash: req.hash };
      if (req.state === "declined") return { outcome: "declined", number: req.number };
      if (req.state === "expired") return { outcome: "expired", number: req.number, wasApproved: req.payBy > 0n };
      if (req.state === "cancelled" || req.state === "paid" || req.state === "none") return { outcome: "cancelled", number: req.number };
      if (o.stopped()) return { outcome: "stopped", number: req.number }; // left open; it expires by itself
      if (Date.now() > giveUpAt) {
        await hub.withdrawRequest(o.mandateId).catch(() => undefined);
        const last = await hub.approvalRequestOf(o.mandateId);
        if (last.state === "approved") return { outcome: "approved", number: last.number, hash: last.hash };
        return { outcome: "expired", number: req.number };
      }
      await o.sleep(APPROVAL_POLL_MS);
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

  async function refuse(intent: Intent, band: "forbidden" | "approval", reason: string, eventName: string, fields: Record<string, unknown>, requestNumber: bigint | null): Promise<PayOutcome> {
    const refusal = await emit(refusalReceipt(intent, `refused: ${reason}`));
    event(eventName, { seq: refusal.seq, ...fields, target: intent.target, valuePlanck: intent.value });
    return { kind: "refused", seq: refusal.seq, band, reason, requestNumber };
  }

  /** Turn the owner's answer into a payment or a refusal. */
  async function afterAnswer(intent: Intent, answer: Answer): Promise<PayOutcome> {
    if (answer.outcome === "stopped") return { kind: "stopped" }; // the request expires by itself
    if (answer.outcome === "halted") return { kind: "halted", reason: HALTED };
    if (answer.outcome !== "approved") {
      const why = {
        declined: `the owner declined request ${nº(answer.number)}`,
        expired: answer.wasApproved
          ? `request ${nº(answer.number)} was approved but its time to pay ran out`
          : `no answer to request ${nº(answer.number)} in time`,
        cancelled: `request ${nº(answer.number)} was cancelled`,
      }[answer.outcome];
      say(`REFUSED (approval): ${why}`);
      return refuse(intent, "approval", why, `approval_${answer.outcome}`, { number: answer.number }, answer.number);
    }
    event("approval_approved", { number: answer.number, requestHash: answer.hash });
    say(`request ${nº(answer.number)} approved`);
    return execute(intent, { number: answer.number, hash: answer.hash });
  }

  /** Receipt BEFORE finality, then submit, then confirm. */
  async function execute(intent: Intent, approved: { number: bigint; hash: Hex } | null): Promise<PayOutcome> {
    const value = BigInt(intent.value);
    const data = dataOf(intent);
    const receipt = await emit({
      action: actionOf(intent),
      approval: approved
        ? { band: "approved", intentHash: approved.hash.toLowerCase() as Hex32, ownerSig: null, nonce: String(approved.number), approvedAt: String(Date.now()) }
        : { band: "auto", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
      input: intent,
      output: { submitting: true }, // intent, not outcome (audit D10)
      outputPublic: null,
    });
    try {
      const { txHash } = approved ? await hub.executeApproved(o.mandateId, data) : await hub.execute(o.mandateId, intent.target, value, data);
      say(`sent ${pas(value)} to ${intent.target} (receipt #${receipt.seq}, tx ${txHash.slice(0, 14)}…)`);
      event("payment", { seq: receipt.seq, target: intent.target, valuePlanck: intent.value, txHash });
      await emit(await confirmInput(receipt.seq, txHash as Hex32));
      return { kind: "paid", seq: receipt.seq, txHash: txHash as Hex, requestNumber: approved?.number ?? null };
    } catch (e) {
      if (isTransient(e)) {
        say(`couldn't reach the chain during payment #${receipt.seq}. Trying again; it isn't recorded as failed`);
        event("payment_not_submitted", { seq: receipt.seq, reason: "chain unreachable" });
        await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} could not be submitted: the chain was unreachable, trying again`));
        return { kind: "transient" };
      }
      // Non-transient failure. Only claim a kill if we can CONFIRM not-live.
      let stillLive: boolean | null;
      try {
        stillLive = await hub.isLive(o.mandateId);
      } catch {
        stillLive = null; // unknown: do not assert a kill
      }
      if (stillLive === false) {
        say("the owner stopped the agent mid-payment, and the chain refused the payment");
        event("payment_stopped", { seq: receipt.seq, reason: "the owner's kill switch took effect mid-action" });
        await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} stopped: the owner's kill switch took effect mid-action`, "stopped"));
        return { kind: "halted", reason: HALTED };
      }
      say(`payment #${receipt.seq} failed: ${String(e).slice(0, 100)}`);
      event("payment_failed", { seq: receipt.seq, error: String(e).slice(0, 200) });
      await emit(noteReceipt(`payment Nº ${receipt.seq.padStart(4, "0")} did not land: ${String(e).slice(0, 100)}`));
      return { kind: "failed", seq: receipt.seq, error: String(e).slice(0, 200) };
    }
  }

  async function pay(intent: Intent, opts: PayOptions): Promise<PayOutcome> {
    const value = BigInt(intent.value);
    // ---- policy gate
    let band: number, reason: string;
    try {
      ({ band, reason } = await hub.canExecute(o.mandateId, intent.target, value));
    } catch (e) {
      if (isTransient(e)) return { kind: "transient" };
      throw e;
    }
    if (band === 0) {
      say(`REFUSED (forbidden): ${reason}`);
      return refuse(intent, "forbidden", reason, "refused", { band: "forbidden", reason }, null);
    }
    if (band === 1) {
      let asked: Asked;
      try {
        asked = await openRequest(intent, opts.replaceOpen);
      } catch (e) {
        if (isTransient(e)) return { kind: "transient" };
        say(`could not ask for approval: ${String(e).slice(0, 100)}`);
        return refuse(intent, "approval", `could not ask the owner (${String(e).slice(0, 80)})`, "refused", { band: "approval", reason: String(e).slice(0, 200) }, null);
      }
      if (asked.kind === "busy") return { kind: "busy", number: asked.req.number, deadline: asked.req.deadline };
      if (!opts.wait) return { kind: "asked", number: asked.req.number, deadline: asked.req.deadline };
      let answer: Answer;
      try {
        answer = await waitForAnswer(asked.req);
      } catch (e) {
        if (isTransient(e)) return { kind: "transient" };
        throw e;
      }
      return afterAnswer(intent, answer);
    }
    return execute(intent, null);
  }

  async function settle(intent: Intent): Promise<PayOutcome> {
    let req: ApprovalRequest;
    try {
      req = await hub.approvalRequestOf(o.mandateId);
    } catch (e) {
      if (isTransient(e)) return { kind: "transient" };
      throw e;
    }
    if (!sameTerms(req, intent)) {
      // The request for these terms is gone (answered and replaced, or cancelled).
      return afterAnswer(intent, { outcome: "cancelled", number: req.number });
    }
    let answer: Answer;
    try {
      answer = await waitForAnswer(req);
    } catch (e) {
      if (isTransient(e)) return { kind: "transient" };
      throw e;
    }
    return afterAnswer(intent, answer);
  }

  async function checkpointIfDue() {
    if (receipts.length && shouldCheckpoint(cpState, receipts[receipts.length - 1].seq, Date.now())) await checkpointNow();
  }

  async function close(ending: string) {
    event("stopping", { reason: ending });
    try {
      const finalReceipt = await emit(noteReceipt(ending));
      await checkpointNow();
      say(`${receipts.length} receipts, the last is #${finalReceipt.seq}. The record is complete.`);
      event("finished", { receipts: receipts.length, finalSeq: finalReceipt.seq });
    } catch (e) {
      console.error(`mandated: shutdown record incomplete: ${String(e).slice(0, 120)}`);
    }
    wal.close();
    hub.destroy();
    rmSync(lockPath, { force: true });
  }

  return {
    pair,
    hub,
    manifest,
    openIntent() {
      const p = join(o.walDir, "open-request.json");
      if (!existsSync(p)) return null;
      try {
        return JSON.parse(readFileSync(p, "utf8"));
      } catch {
        return null;
      }
    },
    receipts,
    pay,
    settle,
    note: (memo) => emit(noteReceipt(memo)),
    checkpointIfDue,
    checkpointNow,
    close,
  };
}

/** A plain payment is a transfer; a payment with call data (a shop order) is a contract call. */
export function actionOf(intent: { target: Hex; value: string; data?: Hex }): Parameters<Attestor["emit"]>[0]["action"] {
  const call = intent.data && intent.data !== "0x";
  return {
    kind: call ? "contract-call" : "transfer",
    chain: "paseo-asset-hub",
    target: intent.target,
    valuePlanck: intent.value,
    callHash: call ? (keccak256(intent.data!) as Hex32) : null,
    txHash: null,
  };
}

export function refusalReceipt(intent: { target: Hex; value: string; data?: Hex }, memo: string): Parameters<Attestor["emit"]>[0] {
  return {
    action: actionOf(intent),
    approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
    input: intent,
    output: { refused: memo },
    outputPublic: memo,
  };
}

export function noteReceipt(memo: string, _kind = "note"): Parameters<Attestor["emit"]>[0] {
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
