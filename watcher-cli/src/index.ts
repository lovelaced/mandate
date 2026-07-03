#!/usr/bin/env node
/**
 * mandate watcher — the counter-artifact. Small enough to read in a sitting.
 *
 *   watcher vectors                      run the committed golden vectors
 *   watcher verify --file receipts.jsonl [--manifest manifest.json]
 *                                        verify a receipt stream offline
 *                                        (rules 1-3 (+8); exits non-zero on
 *                                        the first violation, naming it)
 *
 * Live statement-store subscription (`--agent 0x…`) lands with the daemon's
 * transport work; the verification rules it will run are exactly these.
 */
import { readFileSync } from "node:fs";
import {
  canonicalize,
  hashCanonical,
  blake2b256,
  hashBody,
  merkleRoot,
  verifyMerkleProof,
  verifyBodySig,
  verifyStream,
  ready,
  type Receipt,
  type Manifest,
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
} else {
  console.log("usage: watcher vectors | watcher verify --file receipts.jsonl [--manifest manifest.json]");
  process.exit(cmd ? 1 : 0);
}
