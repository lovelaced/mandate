import { useEffect, useState } from "react";
import { getAgent, type AgentRecord } from "../lib/agents";
import { verifyReceipts, type StreamVerdict } from "../lib/verify";
import { ActivityFeed } from "../components/ActivityFeed";

/** One agent's public record, re-verified by your browser on arrival. */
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
    <div className="container page" style={{ maxWidth: "56rem" }}>
      <h1>{agent.manifest.agentName}</h1>
      <p className="lede" style={{ marginBottom: "0.8rem" }}>
        {verdict
          ? verdict.ok
            ? `Every one of its ${agent.receipts.length} receipts is genuine, in order, and untampered — your browser just checked.`
            : `This record fails verification at receipt ${verdict.firstFailure!.seq}.`
          : "Verifying…"}
      </p>
      <p style={{ margin: "0 0 1.6rem" }}>
        <span className={`pill ${agent.manifest.model.mode === "open-pinned" ? "ok" : ""}`}>
          {agent.manifest.model.mode === "open-pinned"
            ? `open model (${agent.manifest.model.id}) — even its words can be re-checked`
            : `hosted AI (${agent.manifest.model.id}) — actions provable, words not re-checkable`}
        </span>{" "}
        <span className="pill">
          {agent.manifest.authMode === "alias" ? "owner proven to be one real person" : "owner not proven to be one real person"}
        </span>
      </p>

      {chainBroken && (
        <div className="banner-break">
          THIS RECORD IS BROKEN at receipt {verdict!.firstFailure!.seq}: {verdict!.firstFailure!.detail} —
          a receipt has been removed or altered. Do not trust this agent.
        </div>
      )}

      {verdict && (
        <ActivityFeed
          receipts={agent.receipts}
          rulesFor={(seq) => verdict.results.find((x) => x.seq === seq)?.rules ?? []}
          title={agent.manifest.agentName}
        />
      )}

      <p style={{ color: "var(--ink-3)", fontSize: "0.85rem", maxWidth: "62ch", marginTop: "2rem" }}>
        This page can't check whether the AI's decisions were any good — and for hosted AIs,
        whether the words are exactly what the model said. One thing needs no checking: the agent
        has no money or power outside these rules, so an action that isn't in this record didn't
        happen. Verify without trusting this site:{" "}
        <code>npx @mandate/watcher verify --agent {agent.key.slice(0, 10)}…</code>
      </p>
    </div>
  );
}
