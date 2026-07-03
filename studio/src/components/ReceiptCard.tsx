import type { Receipt } from "@mandate/core";
import type { RuleResult } from "@mandate/core";

const KIND_LABEL: Record<string, string> = {
  transfer: "Transfer",
  "contract-call": "Contract call",
  heartbeat: "Heartbeat",
  inference: "Inference",
  statement: "Statement",
  "bulletin-put": "Evidence",
  xcm: "Cross-chain",
  "task-claim": "Task claimed",
  "task-submit": "Work submitted",
};

function planck(v: string | null): string | null {
  if (!v) return null;
  const n = BigInt(v);
  const whole = n / 10_000_000_000n;
  const frac = ((n % 10_000_000_000n) * 100n) / 10_000_000_000n;
  return `${whole}.${frac.toString().padStart(2, "0")} PAS`;
}

export function ReceiptCard({
  receipt,
  rules,
  settleDelayMs,
  stampStaggerMs = 0,
  threaded = false,
}: {
  receipt: Receipt;
  rules: RuleResult[];
  /** entrance delay; undefined = no entrance animation */
  settleDelayMs?: number;
  /** per-row stamp stagger; 0 = rows render instantly */
  stampStaggerMs?: number;
  threaded?: boolean;
}) {
  const base = settleDelayMs ?? 0;
  return (
    <article
      className={`receipt-doc${settleDelayMs !== undefined ? " settle" : ""}`}
      style={settleDelayMs !== undefined ? { animationDelay: `${base}ms` } : undefined}
    >
      {threaded && <span className="thread-node" aria-hidden="true" />}
      <header className="receipt-head">
        <span className="no">Nº {receipt.seq.padStart(4, "0")}</span>
        <span className="kind">{KIND_LABEL[receipt.action.kind] ?? receipt.action.kind}</span>
        {receipt.approval.band === "approved" && <span className="badge approved">✓ human-approved</span>}
        {receipt.approval.band === "auto" && <span className="badge auto">autonomous</span>}
        {planck(receipt.action.valuePlanck) && <span className="amount">{planck(receipt.action.valuePlanck)}</span>}
      </header>
      <div className="receipt-body">
        {receipt.io.outputPublic && <p className="memo">{memoText(receipt)}</p>}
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
    </article>
  );
}

/** The §5.2 amendment rule renders as a sentence, not raw JSON. */
function memoText(r: Receipt): string {
  if (r.action.kind === "heartbeat" && r.io.outputPublic) {
    try {
      const parsed = JSON.parse(r.io.outputPublic);
      if (parsed?.confirms?.seq) {
        return `confirms receipt Nº ${String(parsed.confirms.seq).padStart(4, "0")} landed on-chain · tx ${String(parsed.confirms.txHash).slice(0, 14)}…`;
      }
    } catch {
      /* not a confirm — fall through to the raw memo */
    }
  }
  return r.io.outputPublic ?? "";
}

const RULE_LABEL: Record<string, string> = {
  "1-schema": "well-formed",
  "2-signature": "signature",
  "3-chain-integrity": "chain link",
  "7-checkpoint-inclusion": "checkpointed",
  "8-manifest-consistency": "matches constitution",
};
