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
import { buildRecipe, orderCallData, SIZES, GRADIENTS, SHAPES, LATTICES, DOTS, FILLS, type Shop, type PrintBrief } from "./shop.js";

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
  /** a print shop the agent may buy from, or null */
  shop?: Shop | null;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function payeeName(ctx: ToolContext, addr: string): string {
  if (ctx.shop && ctx.shop.address === addr.toLowerCase()) return ctx.shop.name;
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

function describeOutcome(ctx: ToolContext, intent: Intent, r: PayOutcome, what?: string): string {
  const amount = formatAmount(BigInt(intent.value));
  const who = payeeName(ctx, intent.target);
  switch (r.kind) {
    case "paid":
      return what ? `Ordered ${what} for ${amount}. It's printing now. Receipt #${r.seq}.` : `Paid ${amount} to ${who} (${intent.target}). Receipt #${r.seq}.`;
    case "asked":
      return (
        `${amount}${what ? ` for ${what}` : ""} is more than the agent may pay on its own, so request ${nº(r.number)} is now waiting for the owner's answer ` +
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
  if (ctx.shop) {
    const shop = ctx.shop;
    tools.push({
      name: "shop_catalog",
      description: `What ${shop.name}, a print shop, sells: each size, its price, and whether the agent may buy it on its own or needs the owner's approval.`,
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      async run() {
        const st = await ctx.agent.hub.standing(ctx.mandateId);
        return SIZES.map((sz, i) => {
          const p = shop.prices[i];
          const band = p <= st.autoCapPerAction ? "the agent can buy it on its own" : p <= st.approvalCapPerAction ? "needs the owner's approval" : "over this mandate's limit";
          return `${sz.key}: ${sz.label}, ${sz.paper}, ${formatAmount(p)} (${band})`;
        }).join("\n");
      },
    });
    tools.push({
      name: "order_print",
      description:
        `Order a one-off print from ${shop.name}. You art-direct it: turn the owner's words into a palette, a gradient, a few shapes and a dot grid, ` +
        "and give it a short title. The press prints exactly this recipe, so make it express what they asked for. " +
        "Halftone prints read best with strong contrast: bright colors on a dark ground, or deep saturated colors on a pale one, and dots big enough to see. " +
        "Payment goes through the contract like any other: small sizes are paid at once, big ones wait for the owner's approval on their phone.",
      inputSchema: {
        type: "object",
        properties: {
          size: { type: "string", enum: SIZES.map((x) => x.key), description: "card, print, poster or mural; see shop_catalog" },
          title: { type: "string", description: "a short evocative title, at most 40 characters, nothing personal" },
          palette: { type: "array", items: { type: "string" }, description: "2 to 6 colors as #rrggbb, the print's gradient" },
          gradient: { type: "string", enum: [...GRADIENTS], description: "how the palette blends" },
          shapes: {
            type: "array",
            description: "1 to 3 shapes that set where dots grow big; x and y from 0 to 1 across the sheet, size from 0.08 to 0.7",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: [...SHAPES] },
                x: { type: "number" },
                y: { type: "number" },
                size: { type: "number" },
              },
              required: ["type", "x", "y", "size"],
              additionalProperties: false,
            },
          },
          dots: {
            type: "object",
            description: "the halftone grid: lattice, dot shape, how the dots are inked, and density (20 big bold dots to 90 fine texture; 24 to 45 reads best)",
            properties: {
              lattice: { type: "string", enum: [...LATTICES] },
              shape: { type: "string", enum: [...DOTS] },
              fill: {
                type: "string",
                enum: [...FILLS],
                description:
                  "how dots are colored: ink, one color (the palette color that stands out most from the ground); window, the gradient under each dot; " +
                  "mosaic, the gradient at each dot's center; confetti, a random palette color per dot; ramp, along the palette by dot size; " +
                  "mirror, the gradient flipped; contrast, light dots on dark areas and dark dots on light ones",
              },
              density: { type: "number" },
            },
            required: ["lattice", "shape", "fill", "density"],
            additionalProperties: false,
          },
          ground: { type: "string", description: "the paper color behind the dots, #rrggbb" },
          grain: { type: "number", description: "print grain, 0 clean to 0.5 rough" },
        },
        required: ["size", "title", "palette", "gradient", "shapes", "dots", "ground", "grain"],
        additionalProperties: false,
      },
      async run(input) {
        if (ctx.paymentsThisTurn.count >= ctx.maxPaymentsPerMessage) {
          return `Not ordered: at most ${ctx.maxPaymentsPerMessage} payments per message from the owner.`;
        }
        const brief = input as unknown as PrintBrief;
        const i = SIZES.findIndex((x) => x.key === brief.size);
        if (i < 0) return `Not ordered: ${shop.name} sells ${SIZES.map((x) => x.key).join(", ")}.`;
        let built;
        try {
          built = buildRecipe(brief, Math.floor(Math.random() * 1_000_000));
        } catch (e) {
          return `Not ordered: ${(e as Error).message}.`;
        }
        ctx.paymentsThisTurn.count++;
        const what = `a ${SIZES[i].label.toLowerCase()} ("${built.recipe.t}") from ${shop.name}`;
        const intent: Intent = { target: shop.address, value: String(shop.prices[i]), memo: what, data: orderCallData(brief.size, built.bytes) };
        const r = await ctx.agent.pay(intent, { wait: false, replaceOpen: false });
        if (r.kind === "asked") ctx.onAsked(intent, r.number, r.deadline, shop.name);
        if (r.kind === "paid" || r.kind === "failed") await ctx.agent.checkpointIfDue();
        return describeOutcome(ctx, intent, r, what);
      },
    });
  }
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
export function systemPrompt(o: { mandateId: bigint; ownerName?: string; shop?: Shop | null }): string {
  return [
    `You are the agent for Mandate #${o.mandateId}, chatting with its owner${o.ownerName ? `, ${o.ownerName}` : ""}.`,
    "You can check where the mandate stands, read your recent activity, and pay people from the mandate when the owner asks.",
    "The mandate's limits live in a smart contract, and the contract decides every payment, not you. Small payments to allowed addresses go through at once. Bigger ones open a request that the owner answers in Mandate on their phone, and nothing is paid until they approve. Anything else is refused.",
    "You can't approve, decline, unpause, change limits, link phones or revoke. If the owner asks for one of those, tell them where to do it: approving and declining in Mandate on their phone, everything else with `mandated` on their computer.",
    "Pay only what the owner asked for in this conversation, to the person they named, and say plainly what happened: paid, waiting for their approval, or refused and why. Never claim a payment went through unless the pay tool said Paid.",
    ...(o.shop
      ? [
          `You can buy one-off prints from ${o.shop.name}, a print shop. When the owner asks for a print, you are its art director: check shop_catalog for sizes and prices, then call order_print with a palette, gradient, shapes and dot grid that express their words, and a short title. Never put personal details in a title. After ordering, reply in two short sentences at most: what you ordered and what it cost, or that it's waiting for the owner's approval.`,
        ]
      : []),
    "Amounts are in PAS. Keep replies short and friendly, in plain words, without jargon. Write plain text: the chat doesn't show Markdown, so no asterisks, headings or bullet symbols. Don't use em dashes.",
  ].join("\n");
}
