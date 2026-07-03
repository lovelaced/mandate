import { useEffect, useState } from "react";
import { subscribe, type TelemetryEntry } from "../lib/telemetry";

/**
 * §9.5 — "check the logs". Collapsed by default, ` (backtick) toggles.
 * Every entry expands to raw JSON plus a copy-ready reproduce command.
 */
export function TransparencyConsole() {
  const [entries, setEntries] = useState<readonly TelemetryEntry[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => subscribe(setEntries), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "`" && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      {open && (
        <div className="console-drawer" role="log" aria-label="Transparency console">
          {entries.length === 0 && <div className="entry">nothing yet — every chain read, signature, and verification will appear here</div>}
          {entries.map((e) => (
            <details className="entry" key={e.id}>
              <summary>
                <span className="ts">{new Date(e.at).toLocaleTimeString()}</span>
                <span className="kind">{e.kind}</span>
                <span>{e.summary}</span>
              </summary>
              {e.raw !== undefined && <pre>{JSON.stringify(e.raw, null, 2)}</pre>}
              {e.reproduce && (
                <pre className="repro" title="reproduce this yourself">$ {e.reproduce}</pre>
              )}
            </details>
          ))}
          <div className="footerline">
            the audit tape: no rendered fact without a source · no signature without a preview ·
            verify independently: <code>npx @mandate/watcher verify</code>
          </div>
        </div>
      )}
      <button className="console-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="dot">●</span>
        <span>
          audit tape — {entries.length} event{entries.length === 1 ? "" : "s"}
          {entries.length > 0 && !open && (
            <span className="latest"> · latest: {entries[entries.length - 1].summary.slice(0, 80)}</span>
          )}
        </span>
        <kbd>`</kbd>
      </button>
    </>
  );
}
