import { useEffect, useState } from "react";
import { listAgents, type AgentRecord } from "../lib/agents";
import { Rosette } from "../components/Engraving";

/** The public registry (#/agents) — a ledger of live instruments. */
export function RegistryPage() {
  const [agents, setAgents] = useState<AgentRecord[] | null>(null);

  useEffect(() => {
    listAgents().then(setAgents);
  }, []);

  return (
    <div className="container page">
      <span className="eyebrow">Public registry</span>
      <h1>Every agent, on the record</h1>
      <p className="lede">
        No login, no permission needed. Each entry is a live, verifiable stream — open one and
        your browser re-checks every signature and every link in its chain.
      </p>
      {agents === null && <p className="mono">consulting the registry…</p>}
      {agents?.length === 0 && (
        <div className="empty">
          The registry is empty — <a href="#/create">issue the first mandate</a>.
        </div>
      )}
      {agents && agents.length > 0 && (
        <table className="registry">
          <thead>
            <tr>
              <th>Instrument</th>
              <th>Agent</th>
              <th>Brain</th>
              <th>Receipts</th>
              <th>Standing</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => (
              <tr key={a.key}>
                <td style={{ width: 64, color: "var(--rule-strong)" }}>
                  <a href={`#/agent/${a.key}`} aria-label={`Open ${a.name}`}>
                    <Rosette hex={a.key} size={52} />
                  </a>
                </td>
                <td>
                  <a className="agent-name" href={`#/agent/${a.key}`}>{a.name}</a>
                  <div className="addr">{a.key.slice(0, 26)}…</div>
                  {a.fixture && <span className="badge auto" style={{ marginTop: "0.3rem", display: "inline-block" }}>golden-vector fixture</span>}
                </td>
                <td>
                  <span className={`badge ${a.manifest.model.mode === "open-pinned" ? "pinned" : "hosted"}`}>
                    {a.manifest.model.mode === "open-pinned" ? "open weights" : "hosted"}
                  </span>
                  <div className="addr" style={{ marginTop: "0.3rem" }}>{a.manifest.model.id}</div>
                </td>
                <td className="mono">{a.receipts.length}</td>
                <td><span className="badge live">verifiable</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
