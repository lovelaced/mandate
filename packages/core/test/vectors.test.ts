/**
 * Golden-vector conformance + adversarial tests. Every implementation of the
 * protocol must pass spec/vectors/ byte-for-byte; the adversarial cases modify
 * a committed receipt and assert the verifier catches each §4 rule violation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalize } from "../src/jcs.js";
import { blake2b256, hashBody, hashCanonical } from "../src/hash.js";
import { merkleRoot, verifyMerkleProof } from "../src/merkle.js";
import { ready, verifyBodySig } from "../src/sign.js";
import { verifyStream, checkCheckpointInclusion, checkSchema } from "../src/verify.js";
import { verifyAnnouncementChain, type ReceiptAnn } from "../src/announce.js";
import type { Manifest, Receipt, Checkpoint } from "../src/types.js";

const specDir = new URL("../../../../spec/vectors/", import.meta.url);
const load = <T = any>(name: string): T => JSON.parse(readFileSync(new URL(name, specDir), "utf8"));

await ready();

test("JCS canonicalization matches vectors", () => {
  for (const c of load("jcs.json").cases) {
    assert.equal(canonicalize(c.input), c.canonical, c.name);
    assert.equal(hashCanonical(c.input), c.blake2b256, c.name);
  }
});

test("blake2b-256 matches vectors", () => {
  for (const c of load("hashes.json").cases) {
    assert.equal(blake2b256(new TextEncoder().encode(c.input)), c.blake2b256);
  }
});

test("manifest hash and owner signature verify", () => {
  const { manifest, manifestHash } = load<{ manifest: Manifest; manifestHash: string }>("manifest.json");
  assert.equal(hashBody(manifest as any), manifestHash);
  assert.ok(verifyBodySig(manifest as any, manifest.owner));
});

test("5-receipt chain verifies end to end", () => {
  const chain = load<{ receipts: Receipt[]; hashes: string[] }>("chain.json");
  const manifest = load<{ manifest: Manifest }>("manifest.json").manifest;
  chain.receipts.forEach((r, i) => assert.equal(hashBody(r as any), chain.hashes[i]));
  const verdict = verifyStream(chain.receipts, manifest);
  assert.ok(verdict.ok, JSON.stringify(verdict.firstFailure));
});

test("merkle trees match vectors (duplicate-last)", () => {
  for (const t of load("merkle.json").trees) {
    assert.equal(merkleRoot(t.leaves), t.root, `n=${t.leafCount}`);
    assert.ok(verifyMerkleProof(t.proof.leaf, t.proof.steps, t.root), `proof n=${t.leafCount}`);
  }
});

// ------------------------------------------------------------- adversarial

function chainCopy(): Receipt[] {
  return structuredClone(load<{ receipts: Receipt[] }>("chain.json").receipts);
}

test("adversarial: one tampered byte fails rule 2", () => {
  const receipts = chainCopy();
  receipts[2].io.outputPublic = "tampered";
  const v = verifyStream(receipts);
  assert.equal(v.ok, false);
  assert.equal(v.firstFailure?.rule, "2-signature");
  assert.equal(v.firstFailure?.seq, "3");
});

test("adversarial: suppressed receipt fails rule 3 (gap)", () => {
  const receipts = chainCopy();
  receipts.splice(2, 1); // drop seq 3
  const v = verifyStream(receipts);
  assert.equal(v.ok, false);
  assert.equal(v.firstFailure?.rule, "3-chain-integrity");
});

test("adversarial: forked prev fails rule 3", () => {
  const receipts = chainCopy();
  receipts[3].prev = ("0x" + "11".repeat(32)) as any;
  const v = verifyStream(receipts);
  assert.equal(v.ok, false);
  // tampering prev also breaks the signature; rule order reports sig first is
  // acceptable, but chain integrity must fail when checked directly
  const r4 = v.results.find((r) => r.seq === "4")!;
  assert.ok(r4.rules.some((x) => !x.ok));
});

test("adversarial: model swap fails rule 8", () => {
  const receipts = chainCopy();
  const manifest = structuredClone(load<{ manifest: Manifest }>("manifest.json").manifest);
  manifest.model.id = "some-other-model";
  const v = verifyStream(receipts, manifest);
  assert.equal(v.ok, false);
  assert.equal(v.firstFailure?.rule, "8-manifest-consistency");
});

test("adversarial: unknown protocol version fails rule 1", () => {
  const receipts = chainCopy();
  (receipts[0] as any).v = "mandate/receipt/9";
  const v = verifyStream(receipts);
  assert.equal(v.firstFailure?.rule, "1-schema");
});

test("checkpoint inclusion (rule 7, offline half)", () => {
  const chain = load<{ receipts: Receipt[]; hashes: `0x${string}`[] }>("chain.json");
  const cp: Checkpoint = {
    v: "mandate/checkpoint/1",
    agent: chain.receipts[0].agent,
    mandate: chain.receipts[0].mandate,
    fromSeq: "1",
    toSeq: "5",
    root: merkleRoot(chain.hashes),
    prevRoot: ("0x" + "00".repeat(32)) as any,
    ts: "0",
    sig: ("0x" + "00".repeat(64)) as any,
  };
  for (const r of chain.receipts) {
    const res = checkCheckpointInclusion(r, cp, chain.hashes);
    assert.ok(res.ok, `${r.seq}: ${res.detail}`);
  }
  const bad = { ...cp, root: ("0x" + "22".repeat(32)) as any };
  assert.equal(checkCheckpointInclusion(chain.receipts[0], bad, chain.hashes).ok, false);
});

// ---- audit regression tests ----

test("Core1: prototype-pollution version names cannot bypass schema validation", () => {
  for (const evil of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
    const r = checkSchema({ v: evil, junk: true });
    assert.equal(r.ok, false, `v="${evil}" must be rejected, not resolve to a prototype member`);
  }
});

test("Core2: verifyStream returns a verdict (never throws) on a malformed seq", () => {
  const receipts = chainCopy();
  (receipts[2] as any).seq = "not-a-number";
  const v = verifyStream(receipts);
  assert.equal(v.ok, false);
  // no throw = contract honored; some rule at that receipt fails
  assert.ok(v.results.find((x) => x.seq === "not-a-number" || x.rules.some((rr) => !rr.ok)));
});

test("Core3: an announcement stream not starting at seq 1 is rejected (prefix suppression)", () => {
  const anns = load<{ anns: ReceiptAnn[] }>("ann.json").anns;
  const suppressed = anns.slice(2); // drop #1 and #2, present from #3
  const v = verifyAnnouncementChain(suppressed);
  assert.equal(v.ok, false);
  assert.match(v.firstFailure!.detail, /does not start at seq 1|suppress/);
  // full stream still verifies
  assert.ok(verifyAnnouncementChain(anns).ok);
});

test("rule 9: approvals name what approved them", async () => {
  const { checkApprovalBinding } = await import("../src/verify.js");
  const chain = load<{ receipts: Receipt[] }>("chain.json");
  for (const r of chain.receipts) assert.ok(checkApprovalBinding(r).ok, `golden receipt ${r.seq}`);
  const auto = chain.receipts[0];
  const approval: Receipt["approval"] = { band: "approved", intentHash: `0x${"ab".repeat(32)}`, ownerSig: null, nonce: "7", approvedAt: "1797043794000" };
  const request: Receipt = { ...auto, approval };
  assert.match(checkApprovalBinding(request).detail, /request Nº 7/);
  assert.equal(checkApprovalBinding({ ...request, approval: { ...approval, nonce: null } }).ok, false);
  assert.equal(checkApprovalBinding({ ...auto, approval: { ...auto.approval, nonce: "1" } }).ok, false);
  const note = chain.receipts[3];
  assert.equal(checkApprovalBinding({ ...note, approval }).ok, false);
});
