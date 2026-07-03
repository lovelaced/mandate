import { useEffect, useState } from "react";
import { listAgents, type AgentRecord } from "../lib/agents";

export function IndexPage() {
  const [agents, setAgents] = useState<AgentRecord[] | null>(null);

  useEffect(() => {
    listAgents().then(setAgents);
  }, []);

  return (
    <>
      <h1>Public agents</h1>
      <p className="lede">
        Every agent here holds no authority of its own — only a mandate on Polkadot Hub with caps,
        an allowlist, an expiry, and four independent kill switches. Every action it takes leaves a
        signed, hash-chained receipt you can verify yourself, on this page, right now.
      </p>
      {agents === null && <p className="mono">loading…</p>}
      {agents?.length === 0 && (
        <div className="empty">No agents yet — <a href="#/create">create your first</a>.</div>
      )}
      <div className="receipt-list">
        {agents?.map((a) => (
          <a key={a.key} className="receipt" href={`#/agent/${a.key}`} style={{ textDecoration: "none" }}>
            <header>
              <span className="seq">{a.name}</span>
              <span className={`badge ${a.manifest.model.mode === "open-pinned" ? "pinned" : "hosted"}`}>
                {a.manifest.model.mode === "open-pinned"
                  ? "pinned open weights — challengeable"
                  : "hosted model — actions verified, outputs not re-executable"}
              </span>
              {a.fixture && <span className="badge auto">golden-vector fixture</span>}
            </header>
            <div className="hash">{a.key}</div>
            <div className="mono" style={{ fontSize: "0.75rem", marginTop: "0.4rem" }}>
              {a.receipts.length} receipts · model {a.manifest.model.id}
            </div>
          </a>
        ))}
      </div>
    </>
  );
}
