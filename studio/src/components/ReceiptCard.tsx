import type { Receipt, RuleResult } from "@mandate/core";

/**
 * A receipt reads as one plain sentence at a glance — who did what, with
 * whose permission. The evidence (checks, fingerprints, raw memo) lives
 * one click below, never gone, never in the way.
 */

function planck(v: string | null): string | null {
  if (!v) return null;
  const n = BigInt(v);
  const whole = n / 10_000_000_000n;
  const frac = ((n % 10_000_000_000n) * 100n) / 10_000_000_000n;
  return `${whole}.${frac.toString().padStart(2, "0")} PAS`;
}

function shortAddr(a: string | null): string {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

function confirmsOf(r: Receipt): { seq: string; txHash: string } | null {
  if (r.action.kind !== "heartbeat" || !r.io.outputPublic) return null;
  try {
    const parsed = JSON.parse(r.io.outputPublic);
    return parsed?.confirms?.seq ? parsed.confirms : null;
  } catch {
    return null;
  }
}

/** The glanceable sentence: what happened, in words. */
export function describeReceipt(r: Receipt): string {
  const amount = planck(r.action.valuePlanck);
  const target = shortAddr(r.action.target);
  const refused = r.action.txHash === null && r.io.outputPublic?.toLowerCase().startsWith("refus");
  const confirms = confirmsOf(r);

  switch (r.action.kind) {
    case "transfer":
      if (refused) return `Refused to send ${amount ?? "funds"} — outside its rules`;
      return `Sent ${amount ?? "funds"} to ${target || "an allowed recipient"}`;
    case "contract-call":
      return `Used a contract at ${target}${amount ? ` with ${amount}` : ""}`;
    case "heartbeat": {
      if (confirms) return `Confirmed payment Nº ${confirms.seq.padStart(4, "0")} landed on-chain`;
      // halt notes, failure notes, and plain check-ins carry their own words
      const memo = r.io.outputPublic;
      if (memo && !memo.startsWith("{")) return memo.charAt(0).toUpperCase() + memo.slice(1, 120);
      return "Checked in — still alive, still inside its rules";
    }
    case "inference":
      return "Thought it over (a model call — no money moved)";
    case "statement":
      return "Posted a public note";
    case "bulletin-put":
      return "Filed evidence to public storage";
    case "task-claim":
      return "Took on a paid task";
    case "task-submit":
      return "Handed in finished work";
    case "xcm":
      return `Moved ${amount ?? "funds"} across chains`;
    default:
      return r.action.kind;
  }
}

/** Who said yes — the permission, in words. */
function permission(r: Receipt): { text: string; cls: string } {
  if (r.approval.band === "approved") return { text: "you approved it on your phone", cls: "approved" };
  if (r.approval.band === "auto") return { text: "within its own allowance", cls: "auto" };
  return { text: "for the record", cls: "auto" };
}

const RULE_LABEL: Record<string, string> = {
  "1-schema": "well-formed",
  "2-signature": "signature",
  "3-chain-integrity": "chain link",
  "7-checkpoint-inclusion": "checkpointed",
  "8-manifest-consistency": "matches rulebook",
};

export function ReceiptCard({
  receipt,
  rules,
  settleDelayMs,
  stampStaggerMs = 0,
  threaded = false,
  defaultOpen = false,
}: {
  receipt: Receipt;
  rules: RuleResult[];
  settleDelayMs?: number;
  stampStaggerMs?: number;
  threaded?: boolean;
  /** open the evidence drawer (used by the landing demo) */
  defaultOpen?: boolean;
}) {
  const base = settleDelayMs ?? 0;
  const allOk = rules.length > 0 && rules.every((r) => r.ok);
  const anyFail = rules.some((r) => !r.ok);
  const perm = permission(receipt);
  const when = Number(receipt.ts)
    ? new Date(Number(receipt.ts)).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";

  return (
    <article
      className={`receipt-doc${settleDelayMs !== undefined ? " settle" : ""}`}
      style={settleDelayMs !== undefined ? { animationDelay: `${base}ms` } : undefined}
    >
      {threaded && <span className="thread-node" aria-hidden="true" />}
      <header className="receipt-head">
        <span className={`verdict ${anyFail ? "bad" : allOk ? "good" : "wait"}`} aria-label={anyFail ? "a check failed" : allOk ? "all checks pass" : "checking"}>
          {anyFail ? "✗" : allOk ? "✓" : "…"}
        </span>
        <span className="no">Nº {receipt.seq.padStart(4, "0")}</span>
        <span className="sentence">{describeReceipt(receipt)}</span>
        <span className={`badge ${perm.cls}`}>{perm.text}</span>
        {when && <span className="when">{when}</span>}
      </header>

      <details className="evidence" open={defaultOpen}>
        <summary>the evidence</summary>
        <div className="receipt-body">
          {receipt.io.outputPublic && !confirmsOf(receipt) && (
            <p className="memo mono" style={{ fontSize: "0.72rem" }}>{receipt.io.outputPublic}</p>
          )}
          <ul className="checks">
            {rules.map((r, i) => (
              <li
                key={r.rule}
                className={`${r.ok ? "pass" : "fail"}${stampStaggerMs ? " stamp-in" : ""}`}
                style={stampStaggerMs ? { animationDelay: `${base + i * stampStaggerMs}ms` } : undefined}
              >
                <span className="mark">{r.ok ? "✓" : "✗"}</span>
                <span className="rule-name">{RULE_LABEL[r.rule] ?? r.rule}</span>
                <span className="detail">{r.detail}</span>
              </li>
            ))}
            <li className="pending">
              <span className="mark">…</span>
              <span>on-chain anchor</span>
              <span className="detail">awaiting Hub connection</span>
            </li>
          </ul>
        </div>
        <div className="hashline">sealed by {receipt.agent.slice(0, 20)}… · links to {receipt.prev.slice(0, 20)}…</div>
      </details>
    </article>
  );
}
