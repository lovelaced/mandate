import { useEffect, useState } from "react";
import type { Manifest, Receipt, StreamVerdict } from "../lib/verify";
import { verifyReceipts } from "../lib/verify";
import { ActivityFeed } from "../components/ActivityFeed";
import { log } from "../lib/telemetry";

/**
 * Audit any record (#/audit): open receipts.jsonl (+ optional rulebook) —
 * everything verifies in your browser; nothing is uploaded anywhere.
 * Supports #/audit?src=<url>&manifest=<url> for published records.
 */
export function AuditPage({ query }: { query: URLSearchParams }) {
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [manifest, setManifest] = useState<Manifest | undefined>(undefined);
  const [verdict, setVerdict] = useState<StreamVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadText(name: string, text: string) {
    try {
      if (name === "manifest") {
        const m = JSON.parse(text) as Manifest;
        setManifest(m);
        log({ kind: "verify", summary: `rulebook loaded: ${m.agentName} (${m.model.mode})` });
      } else {
        const rs = text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) as Receipt[];
        setReceipts(rs);
        log({ kind: "verify", summary: `record loaded: ${rs.length} receipts — verifying in-browser` });
      }
      setError(null);
    } catch (e) {
      setError(`Couldn't read that file: ${String(e).slice(0, 120)}`);
    }
  }

  useEffect(() => {
    const src = query.get("src");
    const man = query.get("manifest");
    (async () => {
      if (man) await loadText("manifest", await (await fetch(man)).text());
      if (src) await loadText("receipts", await (await fetch(src)).text());
    })().catch((e) => setError(`Couldn't fetch the record: ${String(e).slice(0, 120)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (receipts) verifyReceipts(receipts, manifest).then(setVerdict);
  }, [receipts, manifest]);

  const chainBroken = verdict?.firstFailure?.rule === "3-chain-integrity";

  return (
    <div className="container page" style={{ maxWidth: "56rem" }}>
      <h1>Check any record yourself</h1>
      <p className="lede">
        Open an agent's <code>receipts.jsonl</code> — and its rulebook, if you have it — and this
        page re-runs every check in your browser. Nothing is uploaded anywhere; this is the
        watcher CLI with buttons.
      </p>

      <div className="filepick-row">
        <label className="filepick">
          <span>receipts.jsonl</span>
          <input
            type="file"
            accept=".jsonl,.json,.txt"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) f.text().then((t) => loadText("receipts", t));
            }}
          />
        </label>
        <label className="filepick">
          <span>manifest.json (optional)</span>
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) f.text().then((t) => loadText("manifest", t));
            }}
          />
        </label>
      </div>

      {error && <div className="banner-break">{error}</div>}

      {receipts && verdict && (
        <>
          <p style={{ fontWeight: 600, margin: "1.6rem 0 0.8rem" }}>
            {verdict.ok
              ? `${manifest?.agentName ?? "This agent"}: every receipt is genuine, in order, and untampered${manifest ? " — and matches its rulebook" : ""}.`
              : `This record fails at receipt ${verdict.firstFailure!.seq}.`}
          </p>
          {chainBroken && (
            <div className="banner-break">
              THIS RECORD IS BROKEN at receipt {verdict.firstFailure!.seq}: {verdict.firstFailure!.detail} —
              a receipt has been removed or altered.
            </div>
          )}
          <ActivityFeed
            receipts={receipts}
            rulesFor={(seq) => verdict.results.find((x) => x.seq === seq)?.rules ?? []}
            title={manifest?.agentName ?? "loaded record"}
          />
        </>
      )}

      {!receipts && !error && (
        <div className="empty" style={{ marginTop: "1.6rem" }}>
          No record loaded yet. A running agent writes one continuously — look for
          <code> record/receipts.jsonl</code> next to the daemon.
        </div>
      )}
    </div>
  );
}
