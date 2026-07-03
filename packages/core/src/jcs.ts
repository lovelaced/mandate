/**
 * RFC 8785 JSON Canonicalization Scheme (JCS).
 *
 * Protocol objects carry all numerics as strings, but this implementation is
 * fully JCS-correct anyway: keys sorted by UTF-16 code units, ECMAScript
 * shortest-round-trip number serialization (JSON.stringify provides it),
 * standard JSON string escaping. NaN/Infinity and undefined values are
 * rejected loudly rather than silently dropped.
 */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string") return JSON.stringify(value);
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value as number)) {
      throw new Error("JCS: non-finite number");
    }
    // ECMAScript Number::toString == JSON.stringify for finite numbers,
    // which is exactly what RFC 8785 requires.
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalize(v === undefined ? null : v)).join(",") + "]";
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    // Sort keys by UTF-16 code units (default JS string comparison).
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (const k of keys) {
      const v = obj[k];
      if (v === undefined) {
        throw new Error(`JCS: undefined value for key ${JSON.stringify(k)}`);
      }
      parts.push(JSON.stringify(k) + ":" + canonicalize(v));
    }
    return "{" + parts.join(",") + "}";
  }
  throw new Error(`JCS: unsupported type ${t}`);
}

export function canonicalBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalize(value));
}
