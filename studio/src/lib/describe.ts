import type { Receipt } from "@mandate/core";

/** One plain sentence per event — subject·verb·object·amount, front-loaded. */

export function planck(v: string | null): string | null {
  if (!v) return null;
  const n = BigInt(v);
  const whole = n / 10_000_000_000n;
  const frac = ((n % 10_000_000_000n) * 100n) / 10_000_000_000n;
  return `${whole}.${frac.toString().padStart(2, "0")}`;
}

export function shortAddr(a: string | null): string {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

export function confirmsOf(r: Receipt): { seq: string; txHash: string } | null {
  if (r.action.kind !== "heartbeat" || !r.io.outputPublic) return null;
  try {
    const parsed = JSON.parse(r.io.outputPublic);
    return parsed?.confirms?.seq ? parsed.confirms : null;
  } catch {
    return null;
  }
}

/** Seq of the payment a later note says never happened: stopped by a kill
 *  switch, failed on-chain, or never submitted. The agent writes its receipt
 *  before the payment is final, so a transfer receipt alone is an intent; the
 *  daemon follows it with "payment Nº 0007 stopped: …" when it did not land. */
export function voidsOf(r: Receipt): string | null {
  if (r.action.kind !== "heartbeat") return null;
  const m = /^payment Nº 0*(\d+) (stopped|did not land|could not be submitted)/i.exec(r.io.outputPublic ?? "");
  return m ? m[1] : null;
}

/** The seqs of every payment in a stream that a later receipt says never happened. */
export function voidedSeqs(receipts: Receipt[]): Set<string> {
  return new Set(receipts.map(voidsOf).filter((seq): seq is string => seq !== null));
}

export type RowState = "ok" | "in" | "stop" | "fail" | "note";

export interface RowView {
  state: RowState;
  glyph: string;
  sentence: string;
  /** provenance: who said yes */
  prov: "auto" | "approved" | "stopped" | null;
  amount: string | null; // "-0.40" | "+0.40"
  amountIn: boolean;
  pending: boolean;
}

export function describe(r: Receipt, voided?: Set<string>): RowView {
  const amt = planck(r.action.valuePlanck);
  const target = shortAddr(r.action.target);
  const memo = r.io.outputPublic ?? "";
  const refused = memo.toLowerCase().startsWith("refused");
  const confirms = confirmsOf(r);
  const prov: RowView["prov"] =
    r.approval.band === "approved" ? "approved" : r.approval.band === "auto" ? "auto" : null;

  const base: RowView = {
    state: "ok",
    glyph: "✓",
    sentence: r.action.kind,
    prov,
    amount: amt ? `-${amt}` : null,
    amountIn: false,
    pending: r.action.txHash === null && r.action.kind === "transfer" && !refused,
  };

  switch (r.action.kind) {
    case "transfer":
      if (refused) return { ...base, state: "stop", glyph: "○", sentence: `Refused to send ${amt ?? "funds"}, which its rules don't allow`, amount: null, pending: false };
      if (voided?.has(String(BigInt(r.seq))))
        return { ...base, state: "note", glyph: "○", sentence: `Tried to send ${amt} to ${target || "an allowed recipient"}. It did not go through.`, prov: null, amount: null, pending: false };
      return { ...base, sentence: `Sent ${amt} to ${target || "an allowed recipient"}` };
    case "heartbeat": {
      if (confirms)
        return { ...base, glyph: "·", state: "note", sentence: `Payment ${confirms.seq.padStart(2, "0")} confirmed on-chain`, amount: null, pending: false, prov: null };
      if (memo && !memo.startsWith("{")) {
        const stopped = /kill switch|no longer live|isn't live|halting|revoked|paused/i.test(memo);
        const failed = /did not land|failed/i.test(memo) && !stopped;
        return {
          ...base,
          state: stopped ? "stop" : failed ? "fail" : "note",
          glyph: stopped ? "■" : failed ? "!" : "·",
          sentence: memo.charAt(0).toUpperCase() + memo.slice(1, 110),
          prov: stopped ? "stopped" : null,
          amount: null,
          pending: false,
        };
      }
      return { ...base, glyph: "·", state: "note", sentence: "Checked in: alive and inside its rules", amount: null, pending: false, prov: null };
    }
    case "task-claim": return { ...base, glyph: "＋", sentence: "Took on a paid task", amount: null, pending: false };
    case "task-submit": return { ...base, glyph: "↑", sentence: "Handed in finished work", amount: null, pending: false };
    case "inference": return { ...base, glyph: "…", state: "note", sentence: "Thought it over. No money moved.", amount: null, pending: false, prov: null };
    case "statement": return { ...base, glyph: "◇", state: "note", sentence: "Posted a public note", amount: null, pending: false };
    case "bulletin-put": return { ...base, glyph: "◇", state: "note", sentence: "Filed evidence to public storage", amount: null, pending: false };
    default: return base;
  }
}

export function timeOf(r: Receipt): string {
  const n = Number(r.ts);
  return n ? new Date(n).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "";
}

export function dayOf(r: Receipt): string {
  const n = Number(r.ts);
  if (!n) return "";
  const d = new Date(n);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "Today";
  const y = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/** Receipt-style totals for a stream. A payment counts once it is not refused
 *  and no later receipt says it was stopped or did not land. */
export function totalsOf(receipts: Receipt[], voided: Set<string> = voidedSeqs(receipts)) {
  let spent = 0n;
  let payments = 0;
  let stops = 0;
  let approved = 0;
  for (const r of receipts) {
    const v = describe(r);
    if (r.action.kind === "transfer" && !v.sentence.startsWith("Refused") && !voided.has(String(BigInt(r.seq)))) {
      spent += BigInt(r.action.valuePlanck ?? "0");
      payments++;
    }
    if (v.state === "stop") stops++;
    if (r.approval.band === "approved") approved++;
  }
  return {
    spent: `${spent / 10_000_000_000n}.${(((spent % 10_000_000_000n) * 100n) / 10_000_000_000n).toString().padStart(2, "0")}`,
    payments,
    stops,
    approved,
    actions: receipts.length,
  };
}
