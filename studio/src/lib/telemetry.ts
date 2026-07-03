/**
 * Transparency console bus (§9.5): every externally-visible thing the studio
 * does streams through here, chronologically, and is mirrored to
 * console.log so devtools tells the same story. Invariants:
 * no rendered fact without a source; no signature without a preview.
 */
export type TelemetryKind =
  | "chain-read"
  | "tx"
  | "statement"
  | "bulletin-fetch"
  | "verify"
  | "host";

export interface TelemetryEntry {
  id: number;
  at: number;
  kind: TelemetryKind;
  summary: string;
  /** raw request/response payload, expandable in the drawer */
  raw?: unknown;
  /** copy-ready reproduce-it-yourself command (dot / cast / watcher) */
  reproduce?: string;
}

type Listener = (entries: readonly TelemetryEntry[]) => void;

let entries: TelemetryEntry[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

export function log(e: Omit<TelemetryEntry, "id" | "at">): void {
  const entry: TelemetryEntry = { id: nextId++, at: Date.now(), ...e };
  entries = [...entries, entry];
  // devtools mirror — same story, structured
  console.log(`[mandate:${entry.kind}]`, entry.summary, entry.raw ?? "");
  for (const l of listeners) l(entries);
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  l(entries);
  return () => listeners.delete(l);
}

export function allEntries(): readonly TelemetryEntry[] {
  return entries;
}
