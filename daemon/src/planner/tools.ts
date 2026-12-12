/**
 * What the AI may do, defined once for every brain (the Claude API loop and
 * the Claude Code CLI over MCP).
 *
 * The list is the security boundary on this side of the chain: there is no
 * tool to approve, decline, unpause, change limits, link phones or revoke, so
 * no conversation can talk the model into them. Every payment goes through
 * Agent.pay(), where the contract decides, and a payment above the automatic
 * cap only opens a request the owner answers on their phone.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Hex } from "viem";
import type { Agent, Intent, PayOutcome } from "../executor/agent.js";
import { nº, utc } from "../executor/agent.js";
import { AmountError, formatAmount, parseAmount } from "../cli/amount.js";

export interface MandateTool {
  name: string;
  description: string;
  /** JSON Schema, strict-compatible: every property required, no extras */
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
  run(input: Record<string, unknown>): Promise<string>;
}

/** Names the owner gave to addresses, from a JSON file: { "Sam": "0x…" }. Kept as written; matched without case. */
export type Contacts = Map<string, Hex>;

export function loadContacts(path: string): Contacts {
  const out: Contacts = new Map();
  if (!existsSync(path)) return out;
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  for (const [name, addr] of Object.entries(raw)) {
    if (/^0x[0-9a-fA-F]{40}$/.test(addr)) out.set(name.trim(), addr.toLowerCase() as Hex);
  }
  return out;
}

export interface ToolContext {
  agent: Agent;
  mandateId: bigint;
  contacts: Contacts;
  /** payments tried since the owner's last message (the per-message limit) */
  paymentsThisTurn: { count: number };
  maxPaymentsPerMessage: number;
  /** called when a payment opened a request the owner has to answer */
  onAsked(intent: Intent, number: bigint, deadline: bigint, payee: string): void;
  /** pause the mandate on-chain (guardian key), or null when the agent can't */
  pause: ((reason: string) => Promise<string>) | null;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function payeeName(ctx: ToolContext, addr: string): string {
  for (const [name, a] of ctx.contacts) if (a === addr.toLowerCase()) return name;
  return short(addr);
}

/** The contract's reasons, in words the owner would use. */
export function plainReason(reason: string): string {
  return (
    {
      "no such mandate": "this mandate doesn't exist",
      revoked: "the mandate was revoked, so it can't pay anyone again",
      paused: "the mandate is paused; only the owner can restart it",
      expired: "the mandate is past its end date",
      "heartbeat lapsed": "the owner hasn't checked in on time, so the mandate stopped itself",
      "epoch cap exceeded": "it would go over the spending cap for this period",
      "above approval cap": "it's more than this mandate can ever pay in one go, even with the owner's approval",
      "target not allowlisted": "that address isn't on the list of people this mandate may pay",
    }[reason] ?? reason
  );
}

function describeOutcome(ctx: ToolContext, intent: Intent, r: PayOutcome): string {
  const amount = formatAmount(BigInt(intent.value));
  const who = payeeName(ctx, intent.target);
  switch (r.kind) {
    case "paid":
      return `Paid ${amount} to ${who} (${intent.target}). Receipt #${r.seq}.`;
    case "asked":
      return (
        `${amount} is more than the agent may pay on its own, so request ${nº(r.number)} is now waiting for the owner's answer ` +
        `(open until ${utc(r.deadline)}). Nothing has been paid yet. The owner answers it in Mandate on their phone. ` +
        `Tell them it's waiting; you'll get a note when they answer.`
      );
    case "busy":
      return `Not asked: request ${nº(r.number)} is still waiting for the owner's answer, and only one request can be open at a time. Nothing was paid.`;
    case "refused":
      return `Refused, nothing was paid: ${plainReason(r.reason)}. (Receipt #${r.seq}.)`;
    case "halted":
      return "Nothing was paid: the mandate isn't live (paused or revoked). Only the owner can restart it, from their computer.";
    case "transient":
      return "Nothing was paid: the network couldn't be reached. It's safe to try again in a minute.";
    case "stopped":
      return "Nothing was paid: the agent is shutting down.";
    case "failed":
      return `The payment didn't go through (receipt #${r.seq}): ${r.error}`;
  }
}

function resolvePayee(ctx: ToolContext, to: string): Hex | string {
  const t = to.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(t)) return t.toLowerCase() as Hex;
  for (const [name, addr] of ctx.contacts) if (name.toLowerCase() === t.toLowerCase()) return addr;
  const names = [...ctx.contacts.keys()];
  return names.length
    ? `I don't know who "${t}" is. People this agent knows: ${names.join(", ")}. A full 0x address works too.`
    : `I don't know who "${t}" is, and the owner hasn't named anyone yet. A full 0x address works.`;
}

export function mandateTools(ctx: ToolContext): MandateTool[] {
  const tools: MandateTool[] = [
    {
      name: "status",
      description:
        "Where the mandate stands right now: whether it's live, how much it holds, what it may pay on its own and with the owner's approval, how much of this period's cap is spent, any request waiting for the owner, and when the mandate ends.",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      async run() {
        const { hub } = ctx.agent;
        const [live, st, req] = await Promise.all([hub.isLive(ctx.mandateId), hub.standing(ctx.mandateId), hub.approvalRequestOf(ctx.mandateId)]);
        const left = st.capPerEpoch > st.spentThisEpoch ? st.capPerEpoch - st.spentThisEpoch : 0n;
        const lines = [
          `Mandate #${ctx.mandateId} is ${live ? "live" : st.revoked ? "revoked" : st.paused ? "paused" : "not live"}.`,
          `Holds ${formatAmount(st.balance)}.`,
          `Pays up to ${formatAmount(st.autoCapPerAction)} at a time on its own, to allowed addresses.`,
          st.approvalCapPerAction > st.autoCapPerAction
            ? `From ${formatAmount(st.autoCapPerAction)} up to ${formatAmount(st.approvalCapPerAction)} needs the owner's approval.`
            : `It can't ask for more.`,
          `This period: ${formatAmount(st.spentThisEpoch)} spent of ${formatAmount(st.capPerEpoch)}, ${formatAmount(left)} left until ${utc(st.epochEnds)}.`,
          `Ends ${new Date(Number(st.expiry) * 1000).toISOString().slice(0, 10)}.`,
        ];
        if (req.state === "open") lines.push(`Request ${nº(req.number)} (${formatAmount(req.value)} to ${payeeName(ctx, req.target)}) is waiting for the owner until ${utc(req.deadline)}.`);
        else if (req.state === "approved") lines.push(`Request ${nº(req.number)} is approved and about to be paid.`);
        else lines.push(req.number > 0n ? `No request is waiting for the owner. The last one, ${nº(req.number)}, is ${req.state}.` : "No request is waiting for the owner.");
        return lines.join("\n");
      },
    },
    {
      name: "recent_activity",
      description: "The agent's last ten entries in its record (payments, refusals, requests, notes), newest last.",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      async run() {
        const recent = ctx.agent.receipts.slice(-10);
        if (recent.length === 0) return "Nothing in the record yet.";
        return recent
          .map((r) => {
            const when = new Date(Number(r.ts)).toISOString().slice(0, 16).replace("T", " ");
            const a = r.action;
            if (a.kind === "transfer" && r.io.outputPublic === null) return `#${r.seq} ${when} paid ${formatAmount(BigInt(a.valuePlanck ?? "0"))} to ${payeeName(ctx, a.target ?? "")}`;
            return `#${r.seq} ${when} ${r.io.outputPublic ?? a.kind}`;
          })
          .join("\n");
      },
    },
    {
      name: "list_contacts",
      description: "The people and places the owner has named, with their addresses. Pay them by name.",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      async run() {
        if (ctx.contacts.size === 0) return "The owner hasn't named anyone yet. Payments need a full 0x address.";
        return [...ctx.contacts].map(([n, a]) => `${n}: ${a}`).join("\n");
      },
    },
    {
      name: "pay",
      description:
        "Pay someone from the mandate. The contract checks every limit: small payments to allowed addresses go through at once, bigger ones open a request the owner answers on their phone, and anything else is refused. Only pay when the owner asked for this payment.",
      inputSchema: {
        type: "object",
        properties: {
          to: { type: "string", description: "a name from list_contacts, or a full 0x address the owner gave" },
          amount_pas: { type: "string", description: "the amount in PAS, like \"0.5\" or \"2\"" },
          reason: { type: "string", description: "one short line saying what it's for, in the owner's words" },
        },
        required: ["to", "amount_pas", "reason"],
        additionalProperties: false,
      },
      async run(input) {
        const to = String(input.to ?? "");
        const reason = String(input.reason ?? "").slice(0, 140);
        if (ctx.paymentsThisTurn.count >= ctx.maxPaymentsPerMessage) {
          return `Not paid: at most ${ctx.maxPaymentsPerMessage} payments per message from the owner. Ask them to confirm the rest in a new message.`;
        }
        const target = resolvePayee(ctx, to);
        if (!target.startsWith("0x")) return target;
        let value: bigint;
        try {
          value = parseAmount(String(input.amount_pas ?? ""), "amount");
        } catch (e) {
          if (e instanceof AmountError) return `Not paid: ${String(input.amount_pas)} isn't an amount in PAS.`;
          throw e;
        }
        if (value <= 0n) return "Not paid: the amount has to be more than zero.";
        ctx.paymentsThisTurn.count++;
        const intent: Intent = { target: target as Hex, value: String(value), memo: reason || "asked in chat" };
        const r = await ctx.agent.pay(intent, { wait: false, replaceOpen: false });
        if (r.kind === "asked") ctx.onAsked(intent, r.number, r.deadline, payeeName(ctx, intent.target));
        if (r.kind === "paid" || r.kind === "failed") await ctx.agent.checkpointIfDue();
        return describeOutcome(ctx, intent, r);
      },
    },
  ];
  if (ctx.pause) {
    const pause = ctx.pause;
    tools.push({
      name: "pause",
      description:
        "Pause the mandate on-chain so the agent can't pay anyone. Use it when the owner asks you to stop. Only the owner can restart it, from their computer.",
      inputSchema: {
        type: "object",
        properties: { reason: { type: "string", description: "one short line saying why" } },
        required: ["reason"],
        additionalProperties: false,
      },
      async run(input) {
        return pause(String(input.reason ?? "asked in chat"));
      },
    });
  }
  return tools;
}

/** The standing instructions for every brain. Kept stable so it caches. */
export function systemPrompt(o: { mandateId: bigint; ownerName?: string }): string {
  return [
    `You are the agent for Mandate #${o.mandateId}, chatting with its owner${o.ownerName ? `, ${o.ownerName}` : ""}.`,
    "You can check where the mandate stands, read your recent activity, and pay people from the mandate when the owner asks.",
    "The mandate's limits live in a smart contract, and the contract decides every payment, not you. Small payments to allowed addresses go through at once. Bigger ones open a request that the owner answers in Mandate on their phone, and nothing is paid until they approve. Anything else is refused.",
    "You can't approve, decline, unpause, change limits, link phones or revoke. If the owner asks for one of those, tell them where to do it: approving and declining in Mandate on their phone, everything else with `mandated` on their computer.",
    "Pay only what the owner asked for in this conversation, to the person they named, and say plainly what happened: paid, waiting for their approval, or refused and why. Never claim a payment went through unless the pay tool said Paid.",
    "Amounts are in PAS. Keep replies short and friendly, in plain words, without jargon. Write plain text: the chat doesn't show Markdown, so no asterisks, headings or bullet symbols. Don't use em dashes.",
  ].join("\n");
}
