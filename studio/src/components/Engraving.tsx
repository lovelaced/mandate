import { useMemo } from "react";
import { bandPaths, rosettePaths, seedFromHex } from "../lib/guilloche";

/** Full-bleed lathe band, used behind the hero. */
export function GuillocheBand({ seed = 7, className = "" }: { seed?: number; className?: string }) {
  const paths = useMemo(() => bandPaths(1200, 380, 26, seed), [seed]);
  return (
    <svg
      className={className}
      viewBox="0 0 1200 380"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      style={{ width: "100%", height: "100%", display: "block" }}
    >
      {paths.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="currentColor" strokeWidth={0.45} opacity={0.42} />
      ))}
    </svg>
  );
}

/** An agent's rosette — engraved from its own public key. */
export function Rosette({ hex, size = 74 }: { hex: string; size?: number }) {
  const paths = useMemo(() => rosettePaths(60, 9, seedFromHex(hex)), [hex]);
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      {paths.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="currentColor" strokeWidth={0.6} opacity={0.65} />
      ))}
    </svg>
  );
}

/** The verification seal, pressed onto a fully-verified receipt stream. */
export function Seal({ text, failed = false }: { text: string; failed?: boolean }) {
  const id = useMemo(() => `sealpath-${Math.abs(seedFromHex(text))}`, [text]);
  return (
    <svg className={`seal${failed ? " failed" : ""}`} viewBox="0 0 120 120" role="img" aria-label={text}>
      <circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" strokeWidth="2.5" />
      <circle cx="60" cy="60" r="49" fill="none" stroke="currentColor" strokeWidth="1" />
      <circle cx="60" cy="60" r="30" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.7" />
      <defs>
        <path id={id} d="M 60 19 A 41 41 0 1 1 59.9 19" fill="none" />
      </defs>
      <text fontSize="10.5" fontFamily="ui-monospace, monospace" letterSpacing="2.5" fill="currentColor" fontWeight="700">
        <textPath href={`#${id}`}>{text.toUpperCase()}</textPath>
      </text>
      <text
        x="60" y="64" textAnchor="middle" fontSize="20" fontWeight="800"
        fontFamily="ui-monospace, monospace" fill="currentColor"
      >
        {failed ? "✗" : "✓"}
      </text>
    </svg>
  );
}
