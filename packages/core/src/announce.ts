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

const U64_RE = /^(0|[1-9][0-9]{0,19})$/;

/**
 * Verify a contiguous announcement stream: signatures, seq continuity, and
 * hash-chain linkage (each ann's prev must equal the previous ann's hash).
 *
 * The stream must START at seq "1" with a zero prev, exactly like the receipt
 * chain — otherwise a suppressed prefix (present the stream from seq k+1 with
 * internally-consistent links) would verify and hide the missing head (audit
 * Core3). A caller resuming from a known predecessor passes `startAfter`.
 */
export function verifyAnnouncementChain(
  anns: ReceiptAnn[],
  startAfter?: { seq: string; hash: Hex32 }
): AnnVerdict {
  let prev: ReceiptAnn | null = startAfter ? ({ seq: startAfter.seq, hash: startAfter.hash } as ReceiptAnn) : null;
  for (const a of anns) {
    if (a.v !== "mandate/receipt-ann/1") {
      return { ok: false, firstFailure: { seq: a.seq, detail: `unknown version ${a.v}` } };
    }
    if (!U64_RE.test(a.seq)) {
      return { ok: false, firstFailure: { seq: a.seq, detail: `malformed seq ${JSON.stringify(a.seq)}` } };
    }
    if (!verifyBodySig(a as unknown as Record<string, unknown>, a.agent)) {
      return { ok: false, firstFailure: { seq: a.seq, detail: "signature does not verify" } };
    }
    if (prev === null) {
      // no predecessor: this MUST be genesis (seq 1, zero prev)
      if (a.seq !== "1") {
        return { ok: false, firstFailure: { seq: a.seq, detail: `stream does not start at seq 1 (starts at ${a.seq}) — a prefix may be suppressed` } };
      }
      if (a.prev !== ZERO_HASH) {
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
