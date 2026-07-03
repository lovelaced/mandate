/**
 * Receipt announcements (spec §1a): the statement plane carries a compact
 * signed announcement per receipt because MAX_STATEMENT_SIZE is 512 bytes
 * and a full receipt does not fit. hash/prev are the receipt-chain values,
 * so watchers detect gaps and forks from announcements alone; bodies are
 * fetched from Bulletin and joined by hash.
 */
import type { KeyringPair } from "@polkadot/keyring/types";
import { canonicalBytes } from "./jcs.js";
import { hashBody, ZERO_HASH, type Hex32 } from "./hash.js";
import { signBody, verifyBodySig } from "./sign.js";
import type { Receipt } from "./types.js";

export const MAX_STATEMENT_SIZE = 512;

export interface ReceiptAnn {
  v: "mandate/receipt-ann/1";
  agent: `0x${string}`;
  seq: string;
  hash: Hex32;
  prev: Hex32;
  sig: `0x${string}`;
}

export function buildAnnouncement(receipt: Receipt, pair: KeyringPair): ReceiptAnn {
  const ann = signBody<ReceiptAnn>(
    {
      v: "mandate/receipt-ann/1",
      agent: receipt.agent,
      seq: receipt.seq,
      hash: hashBody(receipt),
      prev: receipt.prev,
    },
    pair
  );
  const size = canonicalBytes(ann).length;
  if (size > MAX_STATEMENT_SIZE) {
    throw new Error(`announcement is ${size} bytes > MAX_STATEMENT_SIZE ${MAX_STATEMENT_SIZE}`);
  }
  return ann;
}

export interface AnnVerdict {
  ok: boolean;
  firstFailure: { seq: string; detail: string } | null;
}

/**
 * Verify a contiguous announcement stream: signatures, seq continuity, and
 * hash-chain linkage (each ann's prev must equal the previous ann's hash).
 */
export function verifyAnnouncementChain(anns: ReceiptAnn[]): AnnVerdict {
  let prev: ReceiptAnn | null = null;
  for (const a of anns) {
    if (a.v !== "mandate/receipt-ann/1") {
      return { ok: false, firstFailure: { seq: a.seq, detail: `unknown version ${a.v}` } };
    }
    if (!verifyBodySig(a as unknown as Record<string, unknown>, a.agent)) {
      return { ok: false, firstFailure: { seq: a.seq, detail: "signature does not verify" } };
    }
    if (prev === null) {
      if (a.seq === "1" && a.prev !== ZERO_HASH) {
        return { ok: false, firstFailure: { seq: a.seq, detail: "genesis prev must be all zeros" } };
      }
    } else {
      if (BigInt(a.seq) !== BigInt(prev.seq) + 1n) {
        return { ok: false, firstFailure: { seq: a.seq, detail: `SEQ GAP: ${prev.seq} -> ${a.seq}` } };
      }
      if (a.prev !== prev.hash) {
        return { ok: false, firstFailure: { seq: a.seq, detail: `CHAIN FORK: prev ${a.prev} != announced hash of #${prev.seq}` } };
      }
    }
    prev = a;
  }
  return { ok: true, firstFailure: null };
}

/** Join a fetched receipt body to its announcement. */
export function bodyMatchesAnnouncement(receipt: Receipt, ann: ReceiptAnn): boolean {
  return (
    receipt.seq === ann.seq &&
    receipt.agent === ann.agent &&
    hashBody(receipt) === ann.hash
  );
}
