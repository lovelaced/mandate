import { useEffect, useMemo, useState } from "react";
import type { Receipt, RuleResult } from "@mandate/core";
import { describe, dayOf, timeOf, totalsOf, voidedSeqs } from "../lib/describe";
import { Odometer } from "./Odometer";

/**
 * The activity board: rollup banner → one feed with fixed row grammar
 * (glyph · sentence · provenance · right-rail amount) → receipt TOTAL band.
 * Evidence folds under each row. In replay mode rows arrive on a clock, the
 * running total rolls like an odometer, and at most one row pulses "now".
 */
export function ActivityFeed({
  receipts,
  rulesFor,
  replayMs = 0,
  title,
  showTotals = true,
  showRollup = true,
  shownOverride,
}: {
  receipts: Receipt[];
  rulesFor?: (seq: string) => RuleResult[];
  /** >0: rows appear one by one, this many ms apart */
  replayMs?: number;
  /** externally driven row count (scroll-told stories); disables replay */
  shownOverride?: number;
  title?: string;
  showTotals?: boolean;
  showRollup?: boolean;
}) {
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const replay = replayMs > 0 && !reduced && shownOverride === undefined;
  const [shownState, setShown] = useState(replay ? 0 : receipts.length);
  const shown = shownOverride !== undefined ? shownOverride : shownState;

  useEffect(() => {
    if (!replay) {
      setShown(receipts.length);
      return;
    }
    setShown(0);
    let i = 0;
    const t = setInterval(() => {
      i++;
      setShown(i);
      if (i >= receipts.length) clearInterval(t);
    }, replayMs);
    return () => clearInterval(t);
  }, [receipts, replay, replayMs]);

  const visible = receipts.slice(0, shown);
  // Looked up over the whole record, so a payment that a later receipt says was
  // stopped never reads as sent, even while the replay has not reached that receipt.
  const voided = useMemo(() => voidedSeqs(receipts), [receipts]);
  const totals = useMemo(() => totalsOf(visible, voided), [visible, voided]);
  const done = shown >= receipts.length;
  const anyActivity = shownOverride === undefined || shownOverride > 0;
  const finalRow = visible.length > 0 ? describe(visible[visible.length - 1]) : null;

  let lastDay = "";
  return (
    <div className="board">
      <div className="board-head">
        <span className="who">{title ?? "Agent activity"}</span>
        <span className="live">
          {!done && (replay || shownOverride !== undefined) && anyActivity ? <span className="pulse" aria-hidden="true" /> : null}
          {done ? "record complete" : (replay || shownOverride !== undefined) && anyActivity ? "live" : ""}
        </span>
      </div>

      {showRollup && (
        <div className="rollup" aria-live="polite">
          {finalRow?.state === "stop" && done ? (
            <>
              <b>Stopped by you.</b> {totals.payments} payments made,{" "}
              <Odometer value={totals.spent} /> spent — the rest of your money came home.
            </>
          ) : (
            <>
              <b>{done ? "All quiet." : anyActivity ? "Working." : "Waking up."}</b> {totals.payments} payments ·{" "}
              <Odometer value={totals.spent} /> spent
              {totals.approved > 0 ? ` · ${totals.approved} approved by you` : ""}
              {totals.stops > 0 ? ` · stopped by you` : ""}
            </>
          )}
        </div>
      )}

      <ul className="feed">
        {visible.map((r, i) => {
          const v = describe(r, voided);
          const day = dayOf(r);
          const header = day !== lastDay ? day : null;
          lastDay = day;
          const isNow = (replay || shownOverride !== undefined) && !done && i === visible.length - 1;
          const rules = rulesFor?.(r.seq) ?? [];
          const allOk = rules.length > 0 && rules.every((x) => x.ok);
          const anyFail = rules.some((x) => !x.ok);
          return (
            <FeedRow
              key={r.seq}
              header={header}
              v={v}
              isNow={isNow}
              animate={(replay || shownOverride !== undefined) || undefined}
              time={timeOf(r)}
              rules={rules}
              verified={anyFail ? "fail" : allOk ? "ok" : "none"}
              receipt={r}
            />
          );
        })}
      </ul>

      {showTotals && done && visible.length > 0 && (
        <div className="totals">
          <span className="tlabel">Total · {totals.actions} events</span>
          <span className="tval">
            <Odometer value={totals.spent} /> PAS
          </span>
        </div>
      )}
    </div>
  );
}

function FeedRow({
  header,
  v,
  isNow,
  animate,
  time,
  rules,
  verified,
  receipt,
}: {
  header: string | null;
  v: ReturnType<typeof describe>;
  isNow: boolean;
  animate?: boolean;
  time: string;
  rules: RuleResult[];
  verified: "ok" | "fail" | "none";
  receipt: Receipt;
}) {
  return (
    <>
      {header && <li className="feed-day">{header}</li>}
      <li className={`frow is-${isNow ? "now" : v.state}${animate ? " enter" : ""}`}>
        <span className="glyph" aria-hidden="true">{isNow ? "…" : v.glyph}</span>
        <span className="sentence">{v.sentence}</span>
        <span className={`amount${v.amountIn ? " in" : ""}${v.pending ? " pending" : ""}`}>
          {v.amount ?? ""}
        </span>
        <span className="meta">
          {v.prov === "approved" && <span className="prov approved">you approved</span>}
          {v.prov === "stopped" && <span className="prov stopped">you stopped it</span>}
          <span>{time}</span>
          {verified === "fail" && <span style={{ color: "var(--fail)", fontWeight: 600 }}>check failed</span>}
        </span>
        {rules.length > 0 && (
          <details className="evidence">
            <summary>evidence</summary>
            <ul className="checks">
              {rules.map((r) => (
                <li key={r.rule} className={r.ok ? "pass" : "fail"}>
                  <span className="mark">{r.ok ? "✓" : "✗"}</span>
                  <span>{RULE_LABEL[r.rule] ?? r.rule}</span>
                  <span className="detail">{r.detail}</span>
                </li>
              ))}
            </ul>
            <div className="hashline">
              sealed by {receipt.agent.slice(0, 18)}… · links to {receipt.prev.slice(0, 18)}…
            </div>
          </details>
        )}
      </li>
    </>
  );
}

const RULE_LABEL: Record<string, string> = {
  "1-schema": "well-formed",
  "2-signature": "signature",
  "3-chain-integrity": "chain link",
  "7-checkpoint-inclusion": "checkpointed",
  "8-manifest-consistency": "matches rulebook",
};
