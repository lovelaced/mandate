import { useEffect, useState } from "react";
import { getAgent, type AgentRecord } from "../lib/agents";
import { verifyReceipts, type StreamVerdict } from "../lib/verify";
import { ReceiptCard } from "../components/ReceiptCard";
import { Rosette, Seal } from "../components/Engraving";

/**
 * The public glass box: one agent's full record, re-verified by your
 * browser on arrival. A break in the chain is the headline — vermilion,
 * impossible to miss. Verification is the content, not decoration.
 */
export function AgentPage({ agentKey }: { agentKey: string }) {
  const [agent, setAgent] = useState<AgentRecord | null | undefined>(undefined);
  const [verdict, setVerdict] = useState<StreamVerdict | null>(null);

  useEffect(() => {
    (async () => {
      const a = await getAgent(agentKey);
      setAgent(a);
      if (a) setVerdict(await verifyReceipts(a.receipts, a.manifest));
    })();
  }, [agentKey]);

  if (agent === undefined) return <div className="container page"><p className="mono">opening the record…</p></div>;
  if (agent === null)
    return (
      <div className="container page">
        <div className="empty">
          No agent registered at <code>{agentKey.slice(0, 24)}…</code> — <a href="#/agents">back to the registry</a>.
        </div>
      </div>
    );

  const chainBroken = verdict?.firstFailure?.rule === "3-chain-integrity";

  return (
    <div className="container page">
      <div style={{ display: "flex", gap: "1.4rem", alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ color: "var(--rule-strong)" }}><Rosette hex={agent.key} size={84} /></span>
        <div style={{ flex: 1, minWidth: "16rem" }}>
          <span className="eyebrow">Public record</span>
          <h1 style={{ marginBottom: "0.25rem" }}>{agent.manifest.agentName}</h1>
          <div className="mono" style={{ fontSize: "0.62rem", color: "var(--ink-soft)", wordBreak: "break-all" }}>{agent.key}</div>
        </div>
        {verdict && (
          <Seal
            text={verdict.ok ? ` ${agent.receipts.length} receipts · all verify · ` : " verification failed · "}
            failed={!verdict.ok}
          />
        )}
      </div>

      <p style={{ margin: "1.2rem 0 0" }}>
        <span className={`badge ${agent.manifest.model.mode === "open-pinned" ? "pinned" : "hosted"}`}>
          {agent.manifest.model.mode === "open-pinned"
            ? `open model (${agent.manifest.model.id}) — even its words can be re-checked`
            : `hosted AI (${agent.manifest.model.id}) — actions provable, words not re-checkable`}
        </span>{" "}
        <span className={`badge ${agent.manifest.authMode === "alias" ? "approved" : "keymode"}`}>
          {agent.manifest.authMode === "alias" ? "owner proven to be one real person" : "owner not proven to be one real person"}
        </span>
      </p>

      {chainBroken && (
        <div className="banner-break">
          ⚠ THIS RECORD IS BROKEN at receipt {verdict!.firstFailure!.seq}: {verdict!.firstFailure!.detail} —
          a receipt has been removed or altered. Do not trust this agent.
        </div>
      )}

      <div className="receipt-list threaded">
        {agent.receipts.map((r, i) => (
          <ReceiptCard
            key={r.seq}
            receipt={r}
            rules={verdict?.results.find((x) => x.seq === r.seq)?.rules ?? []}
            settleDelayMs={Math.min(i, 8) * 90}
            threaded
          />
        ))}
      </div>

      <footer className="footer-honesty">
        What this page checks: that every receipt is genuine, in order, and untampered. What it
        can't check: whether the AI's decisions were any good — and, for hosted AIs, whether the
        words in a receipt are exactly what the model said (nobody outside the provider can re-run
        it to compare). One thing needs no checking at all: the agent has no money or power outside
        these rules, so an action that isn't in this record didn't happen. Verify it all without
        trusting this website:&nbsp;
        <code>npx @mandate/watcher verify --agent {agent.key.slice(0, 10)}…</code>
      </footer>
    </div>
  );
}
