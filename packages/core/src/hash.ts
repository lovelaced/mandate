import { blake2b } from "@noble/hashes/blake2.js";
import { canonicalBytes } from "./jcs.js";

export type Hex32 = `0x${string}`;

export const ZERO_HASH: Hex32 =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

export function toHex(bytes: Uint8Array): `0x${string}` {
  let s = "0x";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s as `0x${string}`;
}

export function fromHex(hex: string): Uint8Array {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length % 2 !== 0 || /[^0-9a-fA-F]/.test(h)) {
    throw new Error(`invalid hex: ${hex.slice(0, 20)}…`);
  }
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** blake2b-256 of raw bytes, rendered 0x + 64 lowercase hex. */
export function blake2b256(data: Uint8Array): Hex32 {
  return toHex(blake2b(data, { dkLen: 32 })) as Hex32;
}

/** blake2b-256 over the JCS canonicalization of a JSON value. */
export function hashCanonical(value: unknown): Hex32 {
  return blake2b256(canonicalBytes(value));
}

/**
 * Protocol object hash: blake2b256(JCS(body minus sig)).
 * This is both the signed message and the hash-chain link for receipts.
 */
export function hashBody(obj: object): Hex32 {
  const { sig: _sig, ...body } = obj as Record<string, unknown>;
  return hashCanonical(body);
}

/** Commitment: blake2b256(salt32 || JCS(value)). Salt must be 32 bytes. */
export function commit(salt32: Uint8Array, value: unknown): Hex32 {
  if (salt32.length !== 32) throw new Error("commit: salt must be 32 bytes");
  const body = canonicalBytes(value);
  const joined = new Uint8Array(32 + body.length);
  joined.set(salt32, 0);
  joined.set(body, 32);
  return blake2b256(joined);
}
