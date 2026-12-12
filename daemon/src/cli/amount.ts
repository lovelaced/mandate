/**
 * Amounts and durations as people write them.
 *
 * The chain counts PAS in planck (1 PAS = 10^10 planck). People shouldn't
 * have to: every amount flag takes PAS ("0.5", "0.5 PAS", "20"), and every
 * line the CLI prints says PAS. Planck stays available for scripts ("5000planck").
 */

export const UNIT = 10_000_000_000n; // planck per PAS
export const SYMBOL = "PAS";
const DECIMALS = 10;

/** A whole number this big is almost certainly planck typed by habit. */
const PLANCK_GUARD = 1_000_000n;

export class AmountError extends Error {}

/**
 * "0.5", "0.5 PAS", "0.5pas", "20", "1,250.5" → planck. "5000planck" → 5000 planck.
 * Throws AmountError with a sentence the CLI can print as is.
 */
export function parseAmount(input: string, flagName = "amount"): bigint {
  const raw = input.trim();
  const planck = /^(\d[\d_]*)\s*planck$/i.exec(raw);
  if (planck) return BigInt(planck[1].replace(/_/g, ""));
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?\s*(pas)?$/i.exec(raw);
  if (!m || (m[1] === undefined && m[2] === undefined)) {
    throw new AmountError(`--${flagName} "${input}" isn't an amount. Write it in PAS, like 0.5 or 20.`);
  }
  const whole = BigInt((m[1] ?? "0").replace(/,/g, ""));
  const frac = m[2] ?? "";
  if (frac.length > DECIMALS) {
    throw new AmountError(`--${flagName} "${input}" has more than ${DECIMALS} decimal places, the smallest step PAS has.`);
  }
  if (!m[3] && !frac && whole >= PLANCK_GUARD) {
    throw new AmountError(
      `--${flagName} ${input} would be ${formatAmount(whole * UNIT)}. Amounts are in PAS now, not planck: ` +
        `${input} planck is ${formatAmount(whole)}, so write --${flagName} ${trimmed(whole)}. ` +
        `If you do mean ${formatAmount(whole * UNIT)}, write --${flagName} "${input} PAS".`
    );
  }
  return whole * UNIT + BigInt(frac.padEnd(DECIMALS, "0"));
}

/** planck → "1.00 PAS", "0.004 PAS", "12,500.00 PAS". Never rounds a value away. */
export function formatAmount(planck: bigint, withSymbol = true): string {
  const s = trimmed(planck, true);
  return withSymbol ? `${s} ${SYMBOL}` : s;
}

/** planck → "0.50", "12500.00": a plain decimal for JSON, no grouping, no symbol. */
export function toDecimal(planck: bigint): string {
  return trimmed(planck, true).replace(/,/g, "");
}

/** planck → the shortest decimal that is exact ("1", "0.5", "0.004"), optionally grouped with at least two decimals. */
function trimmed(planck: bigint, pretty = false): string {
  const neg = planck < 0n;
  const v = neg ? -planck : planck;
  const whole = v / UNIT;
  let frac = (v % UNIT).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  if (pretty && frac.length < 2) frac = frac.padEnd(2, "0");
  const w = pretty ? whole.toLocaleString("en-US") : whole.toString();
  return `${neg ? "-" : ""}${w}${frac ? "." + frac : ""}`;
}

/**
 * "1500ms", "30s", "15m", "2h", "1d", "1w" → milliseconds. A bare number is
 * read as `bareUnit` so older scripts keep working.
 */
export function parseDuration(input: string, flagName: string, bareUnit: "ms" | "s"): number {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|sec|m|min|h|d|w)?$/i.exec(input.trim());
  if (!m) throw new AmountError(`--${flagName} "${input}" isn't a duration. Write it like 30s, 15m, 2h or 1d.`);
  const n = Number(m[1]);
  const unit = (m[2] ?? bareUnit).toLowerCase();
  const ms: Record<string, number> = { ms: 1, s: 1e3, sec: 1e3, m: 60e3, min: 60e3, h: 3600e3, d: 86_400e3, w: 604_800e3 };
  return Math.round(n * ms[unit]);
}

/** milliseconds → "1.5 seconds", "15 minutes", "1 day". */
export function formatDuration(ms: number): string {
  const units: [number, string][] = [[604_800e3, "week"], [86_400e3, "day"], [3600e3, "hour"], [60e3, "minute"], [1e3, "second"]];
  for (const [size, name] of units) {
    if (ms >= size) {
      const n = Math.round((ms / size) * 10) / 10;
      return `${n} ${name}${n === 1 ? "" : "s"}`;
    }
  }
  return `${ms} ms`;
}
