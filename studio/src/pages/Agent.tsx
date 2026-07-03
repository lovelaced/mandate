import { useEffect, useState } from "react";
import { getAgent, type AgentRecord } from "../lib/agents";
import { verifyReceipts, type StreamVerdict } from "../lib/verify";

/**
 * The public glass box (§9.4): one row per verification rule per receipt,
 * verified live in the browser. A hash-chain break is the headline failure —
 * red banner, loudly.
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

  if (agent === undefined) return <p className="mono">loading…</p>;
  if (agent === null)
    return (
      <div className="empty">
        No agent at <code>{agentKey}</code>. <a href="#/">Back to the index.</a>
      </div>
    );

  const chainBroken = verdict?.firstFailure?.rule === "3-chain-integrity";

  return (
    <>
      <h1>{agent.manifest.agentName}</h1>
      <p className="lede mono" style={{ fontSize: "0.75rem", wordBreak: "break-all" }}>{agent.key}</p>
      <p className="lede">
        <span className={`badge ${agent.manifest.model.mode === "open-pinned" ? "pinned" : "hosted"}`}>
          {agent.manifest.model.mode === "open-pinned"
            ? `pinned open weights (${agent.manifest.model.id}) — divergence is challengeable`
            : `hosted model (${agent.manifest.model.id}) — actions verified, outputs not re-executable`}
        </span>{" "}
        <span className={`badge ${agent.manifest.authMode === "alias" ? "approved" : "keymode"}`}>
          {agent.manifest.authMode === "alias" ? "unique human (ring VRF alias)" : "key-mode — no personhood proof"}
        </span>
      </p>

      {chainBroken && (
        <div className="banner-break">
          ⚠ HASH CHAIN BROKEN at seq {verdict!.firstFailure!.seq}: {verdict!.firstFailure!.detail} — this
          stream has been tampered with or censored.
        </div>
      )}

      <div className="receipt-list">
        {agent.receipts.map((r, i) => {
          const rules = verdict?.results.find((x) => x.seq === r.seq)?.rules ?? [];
          return (
            <article className="receipt" key={r.seq}>
              <header>
                <span className="seq">#{r.seq}</span>
                <span className="kind">{r.action.kind}</span>
                {r.action.valuePlanck && <span className="mono">{r.action.valuePlanck} planck</span>}
                <span
                  className={`badge ${r.approval.band === "approved" ? "approved" : "auto"}`}
                  title={
                    r.approval.band === "approved"
                      ? "the owner signed off on this exact action; the signature verifies on-chain"
                      : r.approval.band === "auto"
                        ? "within the autonomous band the owner configured"
                        : "non-spending record"
                  }
                >
                  {r.approval.band === "approved" ? "✓ human-approved" : r.approval.band === "auto" ? "autonomous" : "record"}
                </span>
              </header>
              {r.io.outputPublic && <div style={{ margin: "0.45rem 0 0", fontSize: "0.9rem" }}>{r.io.outputPublic}</div>}
              <ul className="rules">
                {rules.map((rule) => (
                  <li key={rule.rule} className={rule.ok ? "pass" : "fail"}>
                    <span className="mark">{rule.ok ? "✓" : "✗"}</span>
                    <span>{rule.rule}</span>
                    <span className="detail">{rule.detail}</span>
                  </li>
                ))}
                <li className="pass">
                  <span className="mark">…</span>
                  <span>4-mandate-binding · 7-anchor</span>
                  <span className="detail">awaiting Hub connection (chain rules land with the indexer)</span>
                </li>
              </ul>
              <div className="hash" style={{ marginTop: "0.4rem" }}>prev {i === 0 ? "genesis" : r.prev}</div>
            </article>
          );
        })}
      </div>

      <footer className="footer-honesty">
        What this page does <em>not</em> verify: the semantic quality of outputs, and — for hosted
        models — whether the stated output is what the model really said. The agent has no authority
        outside its mandate; actions that never touched it cannot exist on-chain, which is the point.
        Don't trust this page: <code>npx @mandate/watcher verify --agent {agent.key.slice(0, 10)}…</code>
      </footer>
    </>
  );
}
