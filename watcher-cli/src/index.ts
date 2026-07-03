#!/usr/bin/env node
/**
 * mandate watcher — the counter-artifact. Small enough to read in a sitting.
 *
 *   watcher vectors                      run the committed golden vectors
 *   watcher verify --file receipts.jsonl [--manifest manifest.json]
 *                                        verify a receipt stream offline
 *                                        (rules 1-3 (+8); exits non-zero on
 *                                        the first violation, naming it)
 *   watcher verify-ann --anns anns.jsonl [--bodies receipts.jsonl]
 *                                        verify a statement-plane
 *                                        announcement chain (spec §1a) and,
 *                                        when bodies are supplied, join each
 *                                        body to its announcement by hash —
 *                                        a missing body is data withholding
 *
 * Live statement-store subscription (`--agent 0x…`) wires next; the rules it
 * will run are exactly these.
 */
import { readFileSync } from "node:fs";
import {
  canonicalize,
  canonicalBytes,
  hashCanonical,
  blake2b256,
  hashBody,
  merkleRoot,
  verifyMerkleProof,
  verifyBodySig,
  verifyStream,
  verifyAnnouncementChain,
  bodyMatchesAnnouncement,
  MAX_STATEMENT_SIZE,
  ready,
  type Receipt,
  type Manifest,
  type ReceiptAnn,
} from "@mandate/core";

const args = process.argv.slice(2);
const cmd = args[0];

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

await ready();

if (cmd === "vectors") {
  const dir = new URL("../../spec/vectors/", import.meta.url); // dist/ -> repo /spec/vectors
  const load = (n: string) => JSON.parse(readFileSync(new URL(n, dir), "utf8"));

  for (const c of load("jcs.json").cases) {
    if (canonicalize(c.input) !== c.canonical) fail(`jcs: ${c.name} canonicalization mismatch`);
    if (hashCanonical(c.input) !== c.blake2b256) fail(`jcs: ${c.name} hash mismatch`);
  }
  console.log("✓ jcs vectors");

  for (const c of load("hashes.json").cases) {
    if (blake2b256(new TextEncoder().encode(c.input)) !== c.blake2b256) fail(`hash: ${JSON.stringify(c.input)}`);
  }
  console.log("✓ blake2b-256 vectors");

  const { manifest, manifestHash } = load("manifest.json");
  if (hashBody(manifest) !== manifestHash) fail("manifest hash mismatch");
  if (!verifyBodySig(manifest, manifest.owner)) fail("manifest owner signature");
  console.log("✓ manifest vector");

  const chain = load("chain.json");
  chain.receipts.forEach((r: Receipt, i: number) => {
    if (hashBody(r as any) !== chain.hashes[i]) fail(`chain: receipt #${r.seq} hash mismatch`);
  });
  const verdict = verifyStream(chain.receipts, manifest);
  if (!verdict.ok) fail(`chain: ${verdict.firstFailure!.rule} at seq ${verdict.firstFailure!.seq}`);
  console.log("✓ receipt chain vector (rules 1-3, 8)");

  for (const t of load("merkle.json").trees) {
    if (merkleRoot(t.leaves) !== t.root) fail(`merkle: root n=${t.leafCount}`);
    if (!verifyMerkleProof(t.proof.leaf, t.proof.steps, t.root)) fail(`merkle: proof n=${t.leafCount}`);
  }
  console.log("✓ merkle vectors (1/2/3/5/32 leaves, duplicate-last)");

  const annVec = load("ann.json");
  const annVerdict = verifyAnnouncementChain(annVec.anns);
  if (!annVerdict.ok) fail(`ann: ${annVerdict.firstFailure!.detail} at seq ${annVerdict.firstFailure!.seq}`);
  annVec.anns.forEach((a: ReceiptAnn, i: number) => {
    if (canonicalBytes(a).length > MAX_STATEMENT_SIZE) fail(`ann #${a.seq} exceeds ${MAX_STATEMENT_SIZE}B`);
    if (!bodyMatchesAnnouncement(chain.receipts[i], a)) fail(`ann #${a.seq} does not match its receipt body`);
  });
  console.log("✓ announcement vectors (chain + 512B limit + body join)");
  console.log("all golden vectors pass");
} else if (cmd === "verify") {
  const file = flag("file") ?? fail("verify: --file <receipts.jsonl> required (live --agent mode: pending transport)");
  const receipts: Receipt[] = readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const manifestPath = flag("manifest");
  const manifest: Manifest | undefined = manifestPath
    ? JSON.parse(readFileSync(manifestPath, "utf8"))
    : undefined;

  const verdict = verifyStream(receipts, manifest);
  for (const r of verdict.results) {
    for (const rule of r.rules) {
      console.log(`${rule.ok ? "✓" : "✗"} seq ${r.seq}  ${rule.rule}  ${rule.detail}`);
    }
  }
  if (!verdict.ok) {
    fail(`FIRST VIOLATION: rule ${verdict.firstFailure!.rule} at seq ${verdict.firstFailure!.seq}: ${verdict.firstFailure!.detail}`);
  }
  console.log(`all ${receipts.length} receipts verify (offline rules)`);
} else if (cmd === "verify-ann") {
  const annsFile = flag("anns") ?? fail("verify-ann: --anns <anns.jsonl> required");
  const jsonl = <T>(path: string): T[] =>
    readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const anns = jsonl<ReceiptAnn>(annsFile);

  const verdict = verifyAnnouncementChain(anns);
  for (const a of anns) console.log(`✓ ann seq ${a.seq}  hash ${a.hash.slice(0, 18)}…`);
  if (!verdict.ok) fail(`ANNOUNCEMENT CHAIN: ${verdict.firstFailure!.detail} at seq ${verdict.firstFailure!.seq}`);

  const bodiesFile = flag("bodies");
  if (bodiesFile) {
    const bodies = jsonl<Receipt>(bodiesFile);
    const bySeq = new Map(bodies.map((r) => [r.seq, r]));
    for (const a of anns) {
      const body = bySeq.get(a.seq);
      if (!body) fail(`DATA WITHHELD: announced seq ${a.seq} has no fetchable body`);
      if (!bodyMatchesAnnouncement(body, a)) fail(`BODY MISMATCH at seq ${a.seq}: body hash != announced hash`);
      console.log(`✓ body seq ${a.seq} joins its announcement`);
    }
    const bodyVerdict = verifyStream(bodies);
    if (!bodyVerdict.ok) fail(`BODY STREAM: rule ${bodyVerdict.firstFailure!.rule} at seq ${bodyVerdict.firstFailure!.seq}`);
  }
  console.log(`all ${anns.length} announcements verify${bodiesFile ? " with bodies joined" : " (announcements only — supply --bodies to join)"}`);
} else {
  console.log("usage: watcher vectors | watcher verify --file receipts.jsonl [--manifest manifest.json] | watcher verify-ann --anns anns.jsonl [--bodies receipts.jsonl]");
  process.exit(cmd ? 1 : 0);
}
