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
import type { Hex } from "viem";
import { openAgent, isTransient } from "./executor/agent.js";

export interface UpOptions {
  ws: string;
  hub: Hex;
  mandateId: bigint;
  suri: string;
  manifestPath: string;
  recordDir: string;
  /** WAL holds commitment salts + raw io: NEVER inside the public record */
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

  const agent = await openAgent({
    ws: o.ws,
    hub: o.hub,
    mandateId: o.mandateId,
    suri: o.suri,
    manifestPath: o.manifestPath,
    recordDir: o.recordDir,
    walDir: o.walDir,
    devSeal: o.devSeal,
    approvalWaitSecs: o.approvalWaitSecs,
    say,
    event,
    sleep,
    stopped: () => stopSignal !== null,
  });
  const { hub } = agent;
  say(`session ${agent.pair.address}`);
  say(`mandate #${o.mandateId} on ${o.hub} via ${o.ws}`);
  say(`record → ${o.recordDir}`);
  event("started", { session: agent.pair.address, mandate: o.mandateId, hub: o.hub, ws: o.ws, record: o.recordDir });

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

      // ---- planner (scripted: one fixed payment; `mandated chat` is the AI)
      const intent = { target: o.target, value: String(o.valuePlanck), memo: "scheduled purchase" };
      const r = await agent.pay(intent, { wait: true, replaceOpen: true });
      if (r.kind === "transient") {
        await sleep(backoffMs);
        continue;
      }
      if (r.kind === "stopped") continue; // the loop ends; the request expires by itself
      if (r.kind === "halted") {
        halted = r.reason;
        break;
      }
      acted++;
      if (r.kind === "paid" || r.kind === "failed") await agent.checkpointIfDue(); // audit D8: cadence runs in the loop
      await sleep(o.intervalMs);
    }
  } finally {
    // audit D6: terminal receipt + final checkpoint ALWAYS run, on any exit.
    const ending = halted ?? (stopSignal ? `stopped by the operator (${stopSignal}), shut down cleanly` : "run complete, shut down cleanly");
    if (halted || stopSignal) say(ending);
    await agent.close(ending);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
