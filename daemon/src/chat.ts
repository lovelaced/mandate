/**
 * mandated chat — talk to the agent; it pays within the mandate's limits.
 *
 * One process holds the agent's record (the same openAgent() as `mandated
 * up`), runs one brain (Claude through the API, or Claude Code under the
 * owner's login), and talks to the owner over a transport: the terminal for
 * now. When the AI's payment opens a request, the conversation carries on and
 * a follower waits for the owner's answer on the contract, then pays or
 * refuses and says so. A pause from the phone is noticed within half a minute.
 */
import { createInterface } from "node:readline";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { Keyring } from "@polkadot/keyring";
import type { Hex } from "viem";
import { openAgent, nº, type Intent, type PayOutcome } from "./executor/agent.js";
import { createHubClient } from "./executor/hub.js";
import { loadContacts, mandateTools, systemPrompt, plainReason, type ToolContext } from "./planner/tools.js";
import { claudeApiBrain, type Brain } from "./planner/claude-api.js";
import { claudeCodeBrain } from "./planner/claude-code.js";
import { serveTools } from "./planner/mcp-http.js";
import { formatAmount } from "./cli/amount.js";
import { loadShop, type Shop } from "./planner/shop.js";

export interface ChatOptions {
  ws: string;
  hub: Hex;
  mandateId: bigint;
  suri: string;
  manifestPath: string;
  recordDir: string;
  walDir: string;
  devSeal: boolean;
  brain: "api" | "claude-code";
  model: string;
  effort: "low" | "medium" | "high";
  contactsPath: string;
  /** a pause-only guardian key kept next to the agent, so "stop" can pause on-chain */
  guardianSuri: string | null;
  maxPaymentsPerMessage: number;
  approvalWaitSecs: number;
  /** print the operator's lines (tool calls, receipts) */
  verbose: boolean;
  /** a print shop the agent may buy from (Pointillé Press) */
  shopAddress?: Hex | null;
}

/** How the owner and the agent reach each other. */
export interface Transport {
  /** deliver every owner message to `handle`, one at a time; resolve when the owner is gone */
  run(handle: (text: string) => Promise<string>): Promise<void>;
  /** the agent speaks first (a request answered, the mandate paused) */
  send(text: string): Promise<void>;
  /** stop listening: `run` resolves */
  stop(): void;
}

/** Chat apps show Markdown as literal symbols; keep replies plain. */
export function plainText(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[*•]\s+/gm, "- ")
    .replace(/`([^`\n]+)`/g, "$1")
    .trim();
}

export function terminalTransport(): Transport {
  const tty = process.stdin.isTTY === true;
  const print = (who: string, text: string) => console.log(`${who}: ${text}`);
  let rl: ReturnType<typeof createInterface> | null = null;
  let stopped = false;
  return {
    async run(handle) {
      if (stopped) return; // stopped while starting up
      rl = createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
      if (tty) rl.setPrompt("you: ");
      if (tty) rl.prompt();
      for await (const line of rl) {
        const text = line.trim();
        if (!text) {
          if (tty) rl!.prompt();
          continue;
        }
        if (!tty) print("you", text);
        print("agent", await handle(text));
        if (tty) rl!.prompt();
      }
    },
    async send(text) {
      print("agent", text);
    },
    stop() {
      stopped = true;
      rl?.close();
    },
  };
}

export async function chat(o: ChatOptions, transport: Transport): Promise<void> {
  const operator = (line: string) => {
    if (o.verbose) console.error(`mandated: ${line}`);
  };
  let stopping = false;
  const wakers = new Set<() => void>();
  const wakeAll = () => [...wakers].forEach((w) => w());
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopping) return resolve();
      const done = () => {
        clearTimeout(t);
        wakers.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      wakers.add(done);
    });
  // Ctrl-C and SIGTERM end the chat at its next step and still close the
  // record; registered first so a signal during start-up is handled too.
  const onSignal = () => {
    if (stopping) process.exit(130); // a second Ctrl-C gives up
    stopping = true;
    wakeAll();
    transport.stop();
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
    say: operator,
    event: () => {},
    sleep,
    stopped: () => stopping,
  });

  // The rulebook names the model; receipts repeat it, and rule 8 checks they
  // match. Running a different model than the one the owner signed for would
  // make every receipt say something untrue, so refuse.
  const m = agent.manifest.model;
  if (m.provider !== "anthropic" || m.id !== o.model) {
    await agent.close("chat refused to start: the rulebook names a different model");
    throw new Error(
      `this mandate's rulebook names ${m.provider} ${m.id}, but chat would run Claude ${o.model}. ` +
        `Create a mandate for it with: mandated create --brain anthropic --model-id ${o.model} …`,
    );
  }

  const notes: string[] = [];
  const say = async (text: string) => {
    notes.push(text);
    await transport.send(plainText(text));
  };

  const answeredWhy = (reason: string) =>
    /^the owner declined/.test(reason)
      ? "you declined it"
      : /^no answer/.test(reason)
        ? "it ran out of time without an answer"
        : /was approved but its time to pay ran out/.test(reason)
          ? "it was approved, but its time to pay ran out"
          : /was cancelled/.test(reason)
            ? "it was cancelled"
            : plainReason(reason);

  // ---- following a request the AI opened, until the owner answers
  const following = new Set<string>();
  function follow(intent: Intent, number: bigint, payee: string) {
    const key = String(number);
    if (following.has(key)) return;
    following.add(key);
    (async () => {
      let r: PayOutcome;
      do {
        r = await agent.settle(intent);
        if (r.kind === "transient") await sleep(10_000);
      } while (r.kind === "transient" && !stopping);
      following.delete(key);
      if (stopping && r.kind === "stopped") return;
      const amount = formatAmount(BigInt(intent.value));
      const isOrder = Boolean(intent.data && intent.data !== "0x");
      const text =
        r.kind === "paid"
          ? isOrder
            ? `Request ${nº(number)} was approved, and I ordered ${intent.memo} for ${amount}. It's on the press now (receipt #${r.seq}).`
            : `Request ${nº(number)} was approved, and I paid ${payee} ${amount} (receipt #${r.seq}).`
          : r.kind === "refused"
            ? `Request ${nº(number)} wasn't paid: ${answeredWhy(r.reason)}.`
            : r.kind === "halted"
              ? `Request ${nº(number)} is off: the mandate isn't live anymore, so I can't pay anyone.`
              : r.kind === "failed"
                ? `Request ${nº(number)} was approved, but the payment didn't go through (receipt #${r.seq}).`
                : `Request ${nº(number)} ended without a payment.`;
      if (r.kind === "paid" || r.kind === "failed") await agent.checkpointIfDue();
      await say(text);
    })().catch((e) => operator(`following request ${key} failed: ${String(e).slice(0, 160)}`));
  }

  let wasLive: boolean | null = null;

  // ---- the guardian key, if the owner gave the agent one
  let pause: ToolContext["pause"] = null;
  if (o.guardianSuri) {
    const guardian = new Keyring({ type: "sr25519" }).addFromUri(o.guardianSuri);
    const guardianHub = createHubClient(o.ws, o.hub, guardian, { devSeal: o.devSeal });
    pause = async (reason) => {
      try {
        await guardianHub.pause(o.mandateId);
        wasLive = false; // the watcher shouldn't announce a pause the agent just made
        await agent.note(`paused from chat: ${reason}`);
        return "The mandate is paused on-chain now. Nobody can be paid until the owner restarts it from their computer with `mandated unpause`.";
      } catch (e) {
        return `Couldn't pause the mandate: ${String(e).slice(0, 160)}. The owner can pause it from Mandate on their phone.`;
      }
    };
  }

  let shop: Shop | null = null;
  if (o.shopAddress) {
    shop = await loadShop(agent.hub, o.shopAddress);
    operator(`shop: ${shop.name} at ${shop.address}`);
  }

  const paymentsThisTurn = { count: 0 };
  const ctx: ToolContext = {
    agent,
    mandateId: o.mandateId,
    contacts: loadContacts(o.contactsPath),
    paymentsThisTurn,
    maxPaymentsPerMessage: o.maxPaymentsPerMessage,
    onAsked: (intent, number, _deadline, payee) => follow(intent, number, payee),
    pause,
    shop,
  };
  const tools = mandateTools(ctx);
  const system = systemPrompt({ mandateId: o.mandateId, shop });
  const privateDir = join(o.walDir, "chat");
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });

  let server: Awaited<ReturnType<typeof serveTools>> | null = null;
  let brain: Brain;
  if (o.brain === "api") {
    brain = claudeApiBrain({ tools, system, model: o.model, effort: o.effort, historyPath: join(privateDir, "claude-api-history.json"), log: operator });
  } else {
    server = await serveTools(tools, operator);
    brain = claudeCodeBrain({ tools, server, system, model: o.model, dir: privateDir, log: operator });
  }
  operator(`mandate #${o.mandateId}, brain: ${brain.label}`);

  // ---- notice a pause or revoke made elsewhere (the phone, the owner key)
  const watch = (async () => {
    while (!stopping) {
      try {
        const live = await agent.hub.isLive(o.mandateId);
        if (wasLive === true && !live) await say("The mandate isn't live anymore (it was paused or revoked), so I can't pay anyone until you restart it from your computer.");
        if (wasLive === false && live) await say("The mandate is live again.");
        wasLive = live;
      } catch {
        /* unreachable chain: try again next round */
      }
      await sleep(30_000);
    }
  })();

  // ---- pick up a request a previous run opened
  try {
    const req = await agent.hub.approvalRequestOf(o.mandateId);
    if (req.state === "open" || req.state === "approved") {
      const name = shop && req.target === shop.address ? shop.name : ([...ctx.contacts].find(([, a]) => a === req.target)?.[0] ?? `${req.target.slice(0, 6)}…${req.target.slice(-4)}`);
      const saved = agent.openIntent();
      const intent = saved && saved.number === String(req.number) ? saved.intent : { target: req.target, value: String(req.value), memo: "asked earlier in chat" };
      follow(intent, req.number, name);
    }
  } catch {
    /* checked again when the AI next pays */
  }

  try {
    // Every message carries where the mandate stands right now, read from the chain.
    // The brain's conversation can outlive a run (Claude Code keeps its session), so
    // what it remembers about requests and money can be stale; this can't be.
    const statusTool = tools.find((t) => t.name === "status");
    await transport.run(async (text) => {
      paymentsThisTurn.count = 0;
      const pending = notes.splice(0);
      const live = statusTool ? await statusTool.run({}).catch(() => null) : null;
      if (live) pending.push(`Where the mandate stands right now, read from the chain (this overrides anything earlier in the conversation):\n${live}`);
      return plainText(await brain.reply(text, pending));
    });
    // The owner is gone (end of input). Give an open request a moment to settle in tests and scripts.
    while (following.size > 0 && !stopping) await sleep(1_000);
  } finally {
    stopping = true;
    wakeAll();
    await watch.catch(() => undefined);
    await server?.close();
    await agent.close("chat ended, shut down cleanly");
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
