/**
 * Watcher verification rules (spec/PROTOCOL.md §4).
 *
 * This module implements the offline-checkable subset — rules 1, 2, 3, the
 * Merkle-path half of 7, and the receipt-vs-manifest half of 8 — as pure
 * functions shared by watcher-cli and the studio glass box. Rules needing
 * chain state (4, 5, 6, the anchor half of 7, 9) take injected providers so
 * transports stay swappable and testable.
 */
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { hashBody, ZERO_HASH, type Hex32 } from "./hash.js";
import { merkleProof, merkleRoot, verifyMerkleProof } from "./merkle.js";
import { verifyBodySig } from "./sign.js";
import type { Checkpoint, Manifest, Receipt } from "./types.js";

export type RuleId =
  | "1-schema"
  | "2-signature"
  | "3-chain-integrity"
  | "7-checkpoint-inclusion"
  | "8-manifest-consistency";

export interface RuleResult {
  rule: RuleId;
  ok: boolean;
  detail: string;
}

// spec/ is the root of truth. In Node the schemas self-load from the repo;
// browser bundles must inject them (as JSON imports) via setSchemas() before
// the first verification.
const ajv = new Ajv2020({ allErrors: false, strict: false });
let validators: Record<string, ValidateFunction> | null = null;

export interface SchemaSet {
  receipt: object;
  checkpoint: object;
  manifest: object;
  receiptAnn?: object;
}

export function setSchemas(schemas: SchemaSet): void {
  validators = {
    "mandate/receipt/1": ajv.compile(schemas.receipt),
    "mandate/checkpoint/1": ajv.compile(schemas.checkpoint),
    "mandate/manifest/1": ajv.compile(schemas.manifest),
    ...(schemas.receiptAnn ? { "mandate/receipt-ann/1": ajv.compile(schemas.receiptAnn) } : {}),
  };
}

function getValidators(): Record<string, ValidateFunction> {
  if (validators) return validators;
  const fs = (globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } }).process?.getBuiltinModule?.("node:fs") as
    | { readFileSync: (p: URL, e: string) => string }
    | undefined;
  if (!fs) {
    throw new Error("schemas not loaded — call setSchemas() before verifying (browser bundles must inject spec/*.schema.json)");
  }
  const specDir = new URL("../../../../spec/", import.meta.url); // dist/src/ -> repo root /spec/
  const load = (name: string) => JSON.parse(fs.readFileSync(new URL(name, specDir), "utf8"));
  setSchemas({
    receipt: load("receipt.schema.json"),
    checkpoint: load("checkpoint.schema.json"),
    manifest: load("manifest.schema.json"),
    receiptAnn: load("receipt-ann.schema.json"),
  });
  return validators!;
}

export function checkSchema(obj: unknown): RuleResult {
  const vals = getValidators();
  const v = (obj as { v?: unknown })?.v;
  if (typeof v !== "string" || !(v in vals)) {
    return { rule: "1-schema", ok: false, detail: `unknown protocol version ${JSON.stringify(v)}` };
  }
  const validate = vals[v];
  const ok = validate(obj) as boolean;
  return {
    rule: "1-schema",
    ok,
    detail: ok ? v : ajv.errorsText(validate.errors ?? undefined),
  };
}

export function checkSignature(obj: Record<string, unknown>, pubkey: string): RuleResult {
  const ok = verifyBodySig(obj, pubkey);
  return { rule: "2-signature", ok, detail: ok ? "sr25519 valid" : "signature does not verify" };
}

export function checkChainIntegrity(receipt: Receipt, prevReceipt: Receipt | null): RuleResult {
  if (prevReceipt === null) {
    if (receipt.seq !== "1") {
      return { rule: "3-chain-integrity", ok: false, detail: `first observed seq is ${receipt.seq}, no predecessor supplied` };
    }
    const ok = receipt.prev === ZERO_HASH;
    return { rule: "3-chain-integrity", ok, detail: ok ? "genesis" : "genesis prev must be all zeros" };
  }
  if (BigInt(receipt.seq) !== BigInt(prevReceipt.seq) + 1n) {
    return { rule: "3-chain-integrity", ok: false, detail: `SEQ GAP: ${prevReceipt.seq} -> ${receipt.seq}` };
  }
  const expected = hashBody(prevReceipt as unknown as Record<string, unknown>);
  const ok = receipt.prev === expected;
  return {
    rule: "3-chain-integrity",
    ok,
    detail: ok ? `prev == hash(#${prevReceipt.seq})` : `CHAIN FORK: prev ${receipt.prev} != hash(#${prevReceipt.seq}) ${expected}`,
  };
}

/** Rule 7 (offline half): the receipt hash has a valid Merkle path to the checkpoint root. */
export function checkCheckpointInclusion(
  receipt: Receipt,
  checkpoint: Checkpoint,
  /** hashes of all receipts fromSeq..=toSeq, in order */
  rangeHashes: Hex32[]
): RuleResult {
  const from = BigInt(checkpoint.fromSeq);
  const to = BigInt(checkpoint.toSeq);
  const seq = BigInt(receipt.seq);
  if (seq < from || seq > to) {
    return { rule: "7-checkpoint-inclusion", ok: false, detail: `seq ${receipt.seq} outside checkpoint range ${checkpoint.fromSeq}..${checkpoint.toSeq}` };
  }
  if (BigInt(rangeHashes.length) !== to - from + 1n) {
    return { rule: "7-checkpoint-inclusion", ok: false, detail: "range hash count mismatch" };
  }
  const idx = Number(seq - from);
  const leaf = hashBody(receipt as unknown as Record<string, unknown>);
  if (rangeHashes[idx] !== leaf) {
    return { rule: "7-checkpoint-inclusion", ok: false, detail: "receipt hash not at expected leaf position" };
  }
  const root = merkleRoot(rangeHashes);
  if (root !== checkpoint.root) {
    return { rule: "7-checkpoint-inclusion", ok: false, detail: `recomputed root ${root} != checkpoint root ${checkpoint.root}` };
  }
  const proof = merkleProof(rangeHashes, idx);
  const ok = verifyMerkleProof(leaf, proof, checkpoint.root);
  return { rule: "7-checkpoint-inclusion", ok, detail: ok ? `included in ${checkpoint.fromSeq}..${checkpoint.toSeq}` : "merkle path invalid" };
}

/** Rule 8 (offline half): receipt model descriptor equals the manifest's. */
export function checkManifestConsistency(receipt: Receipt, manifest: Manifest): RuleResult {
  const mismatches: string[] = [];
  if (receipt.model.provider !== manifest.model.provider) mismatches.push("provider");
  if (receipt.model.id !== manifest.model.id) mismatches.push("id");
  if (receipt.model.weightsHash !== manifest.model.weightsHash) mismatches.push("weightsHash");
  if (receipt.model.mode !== manifest.model.mode) mismatches.push("mode");
  const ok = mismatches.length === 0;
  return {
    rule: "8-manifest-consistency",
    ok,
    detail: ok ? `${manifest.model.mode}` : `model fields differ from manifest: ${mismatches.join(", ")}`,
  };
}

export interface StreamVerdict {
  ok: boolean;
  results: { seq: string; rules: RuleResult[] }[];
  firstFailure: { seq: string; rule: RuleId; detail: string } | null;
}

/**
 * Verify a contiguous receipt stream offline (rules 1–3 per receipt,
 * plus rule 8 when a manifest is supplied).
 */
export function verifyStream(receipts: Receipt[], manifest?: Manifest): StreamVerdict {
  const results: StreamVerdict["results"] = [];
  let firstFailure: StreamVerdict["firstFailure"] = null;
  let prev: Receipt | null = null;
  for (const r of receipts) {
    const rules: RuleResult[] = [
      checkSchema(r),
      checkSignature(r as unknown as Record<string, unknown>, r.agent),
      checkChainIntegrity(r, prev),
    ];
    if (manifest) rules.push(checkManifestConsistency(r, manifest));
    for (const rr of rules) {
      if (!rr.ok && firstFailure === null) {
        firstFailure = { seq: r.seq, rule: rr.rule, detail: rr.detail };
      }
    }
    results.push({ seq: r.seq, rules });
    prev = r;
  }
  return { ok: firstFailure === null, results, firstFailure };
}
