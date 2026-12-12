/**
 * Mandate's room in the Polkadot app's Chats.
 *
 * The app runs this worker in the background (no page) while it's alive. It
 * watches the mandates this phone is linked to, and when an agent asks to pay
 * more than it may pay on its own, it posts a card with Approve and Decline
 * and raises a notification. A tap sends the answer from this phone's Mandate
 * account, the same transaction the Mandate screen sends, so the contract
 * sees the phone's answer and nothing else.
 *
 * The worker restarts from scratch whenever the app does, so everything it
 * must not repeat (the room, which requests already have a card, what each
 * card says) lives in the app's storage for Mandate.
 */
import { getChatManager, getHostLocalStorage, getNotificationManager } from "@parity/product-sdk-host";
import type { Hex } from "viem";
import { ownerSession, loadLinked, type MandateView } from "../lib/owner/session";

const POLL_MS = 15_000;
const STATE_KEY = "mandate:room";

type CardState = "open" | "sending" | "approved" | "declined" | "paid" | "expired" | "cancelled" | "failed";
interface Card {
  hub: Hex;
  id: string;
  number: string;
  /** planck */
  value: string;
  target: Hex;
  /** unix seconds */
  deadline: string;
  /** the payee's name when it's a named contract (a shop) */
  payee?: string | null;
  state: CardState;
  note?: string;
  messageId?: string;
}
interface RoomState {
  roomId?: string;
  greeted?: boolean;
  cards: Record<string, Card>;
}

const log = (...a: unknown[]) => console.log("[mandate-room]", ...a.map((x) => (typeof x === "string" ? x : JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? String(v) : v)))));
const keyOf = (hub: string, id: string | bigint, number: string | bigint) => `${hub.toLowerCase()}:${String(id)}:${String(number)}`;
const pas = (planck: bigint) => {
  const frac = (planck % 10_000_000_000n).toString().padStart(10, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${(planck / 10_000_000_000n).toLocaleString("en-US")}.${frac} PAS`;
};
const short = (a: string) => `${a.toLowerCase().slice(0, 6)}...${a.toLowerCase().slice(-4)}`;
const clock = (unixSec: bigint) => new Date(Number(unixSec) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- storage

async function loadState(): Promise<RoomState> {
  const s = await getHostLocalStorage();
  const v = (await s?.readJSON(STATE_KEY)) as RoomState | null | undefined;
  return v && typeof v === "object" ? { ...v, cards: v.cards ?? {} } : { cards: {} };
}
let saving = Promise.resolve();
function saveState(state: RoomState): Promise<void> {
  saving = saving.then(async () => {
    const s = await getHostLocalStorage();
    await s?.writeJSON(STATE_KEY, state);
  });
  return saving;
}

// ---------------------------------------------------------------- the card

type Node = Record<string, unknown>;
const text = (t: string, style?: string, color?: string): Node => ({
  tag: "Text",
  value: { modifiers: [], props: { style, color }, children: [{ tag: "String", value: { text: t } }] },
});
const button = (label: string, action: string, variant: "Primary" | "Secondary", enabled: boolean, loading = false): Node => ({
  tag: "Button",
  value: { modifiers: [{ tag: "FillWidth", value: true }], props: { text: label, variant, enabled, loading, clickAction: action }, children: [] },
});
const column = (children: Node[], gap = 0): Node => ({
  tag: "Column",
  value: {
    modifiers: gap ? [{ tag: "Padding", value: { top: gap, bottom: gap, start: 0, end: 0 } }] : [],
    props: { horizontalAlignment: undefined, verticalArrangement: undefined },
    children,
  },
});

const STATUS: Record<CardState, string> = {
  open: "",
  sending: "Sending your answer to the network. This usually takes under a minute.",
  approved: "Approved. Your agent pays it on its next check.",
  declined: "Declined. Nothing was paid.",
  paid: "Paid.",
  expired: "This request ran out of time. Nothing was paid.",
  cancelled: "The agent withdrew this request. Nothing was paid.",
  failed: "",
};

function drawCard(c: Card): Node {
  const open = c.state === "open" || c.state === "failed";
  const lines: Node[] = [
    text(`Your agent wants to pay ${pas(BigInt(c.value))} to ${c.payee ?? short(c.target)}`, "TitleMediumRegular"),
    text(`Mandate #${c.id}, request Nº ${c.number}. ${open ? `Answer by ${clock(BigInt(c.deadline))}.` : ""}`.trim(), "BodySmallRegular", "FgSecondary"),
  ];
  if (c.state === "failed" && c.note) lines.push(text(c.note, "BodySmallRegular", "FgError"));
  if (open || c.state === "sending") {
    lines.push(column([button("Approve", "approve", "Primary", open, c.state === "sending"), button("Decline", "decline", "Secondary", open)], 6));
  } else {
    lines.push(text(STATUS[c.state], "BodyMediumRegular", c.state === "paid" || c.state === "approved" ? "FgSuccess" : "FgSecondary"));
  }
  return column(lines, 4);
}

// ---------------------------------------------------------------- main

async function main() {
  const host = await getChatManager();
  if (!host) return log("not inside the Polkadot app");
  const chat = host;
  const state = await loadState();

  const room = await chat.registerRoom({
    roomIdSource: "mandate",
    name: "Mandate",
    // Build 1100 takes no icon string here; see scripts/build-worker.mjs.
    icon: undefined as unknown as string,
    config: { productSource: false, reactionDetails: false, reportSeen: false },
  });
  state.roomId = room.roomId;
  if (!state.greeted) {
    await chat.sendMessage(room.roomId, {
      tag: "Text",
      value: {
        text:
          "This is Mandate. When an agent you linked this phone to asks to pay more than it may pay on its own, the request shows up here with Approve and Decline, and the Polkadot app lets you know. Pausing and revoking are in Mandate itself.",
      },
    });
    state.greeted = true;
  }
  await saveState(state);

  // Redraw hooks for cards on screen, by message id.
  const redraws = new Map<string, () => void>();
  const redraw = (c: Card) => (c.messageId ? redraws.get(c.messageId)?.() : undefined);

  async function answer(c: Card, action: "approve" | "decline") {
    if (c.state !== "open" && c.state !== "failed") return;
    c.state = "sending";
    c.note = undefined;
    redraw(c);
    await saveState(state);
    try {
      const session = await ownerSession();
      await session.send(c.hub, action === "approve" ? "approveRequest" : "declineRequest", [BigInt(c.id), BigInt(c.number)]);
      c.state = action === "approve" ? "approved" : "declined";
    } catch (e) {
      log("answer failed", String(e));
      c.state = "failed";
      c.note = `That didn't go through: ${String((e as Error)?.message ?? e).slice(0, 120)}. Try again, or answer it in Mandate.`;
    }
    redraw(c);
    await saveState(state);
  }

  chat.onCustomMessageRenderingRequest((req) => ({
    subscribe(observer) {
      const c = Object.values(state.cards).find((x) => x.messageId === req.messageId);
      if (!c) {
        observer.next?.(text("This request is no longer on this phone.", "BodySmallRegular", "FgSecondary") as never);
        return { unsubscribe() {} };
      }
      const draw = () => observer.next?.(drawCard(c) as never);
      redraws.set(req.messageId, draw);
      draw();
      const off = req.subscribeActions((actionId) => {
        if (actionId === "approve" || actionId === "decline") void answer(c, actionId);
      });
      return {
        unsubscribe() {
          off();
          if (redraws.get(req.messageId) === draw) redraws.delete(req.messageId);
        },
      };
    },
  }));

  // Typed messages: the room carries approvals; the conversation lives with the agent.
  chat.subscribeAction(async (a) => {
    if (a.roomId !== room.roomId || a.payload.tag !== "MessagePosted") return;
    await chat.sendMessage(room.roomId, {
      tag: "Text",
      value: { text: "This room is for answering your agents' requests. To talk to an agent, run mandated chat on the computer it runs on." },
    });
  });

  const notify = await getNotificationManager().catch(() => null);

  async function poll() {
    let linked;
    try {
      linked = await loadLinked();
    } catch (e) {
      return log("couldn't read linked mandates", String(e));
    }
    if (linked.length === 0) return;
    let session;
    try {
      session = await ownerSession();
    } catch (e) {
      return log("no session yet", String(e));
    }
    for (const m of linked) {
      let v: MandateView;
      try {
        v = await session.view(m.hub, BigInt(m.id));
      } catch (e) {
        log("read failed", m, String(e));
        continue;
      }
      const r = v.request;
      if (r.number === 0n) continue;
      const k = keyOf(m.hub, m.id, r.number);
      let c = state.cards[k];
      if (!c && r.state === "open" && v.linked && v.live) {
        c = {
          hub: m.hub,
          id: m.id,
          number: String(r.number),
          value: String(r.value),
          target: r.target,
          deadline: String(r.deadline),
          payee: await session.nameOf(r.target).catch(() => null),
          state: "open",
        };
        state.cards[k] = c;
        await saveState(state);
        const sent = await chat.sendMessage(
          room.roomId,
          { tag: "Custom", value: { messageType: "approval", payload: "0x01" } },
          { alt: `Your agent wants to pay ${pas(r.value)}${c.payee ? ` to ${c.payee}` : ""}` },
        );
        c.messageId = sent.messageId;
        await saveState(state);
        try {
          await notify?.push({ text: `Your agent wants to pay ${pas(r.value)}${c.payee ? ` to ${c.payee}` : ""}. Open Mandate in Chats to answer.` } as never);
        } catch (e) {
          log("notification failed", String(e));
        }
        continue;
      }
      if (!c) continue;
      // Follow the chain, whatever this phone did.
      const next: CardState | null =
        r.state === "paid" ? "paid" : r.state === "declined" ? "declined" : r.state === "expired" ? "expired" : r.state === "cancelled" ? "cancelled" : r.state === "approved" ? "approved" : null;
      if (next && next !== c.state && c.state !== "sending") {
        c.state = next;
        redraw(c);
        await saveState(state);
      }
    }
  }

  for (;;) {
    await poll().catch((e) => log("poll failed", String(e)));
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

main().catch((e) => log("stopped", String(e)));
