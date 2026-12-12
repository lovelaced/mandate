#!/usr/bin/env node
/**
 * mandate watcher — the counter-artifact. Verifies agent records with no
 * help from any website or server. Small enough to read in one sitting.
 *
 * Exit codes: 0 = everything verifies · 1 = a check failed (first failure
 * is named on stderr) · 2 = bad usage. `--json` makes every command emit a
 * single machine-readable JSON object on stdout — built for scripts and AI
 * agents as much as for people.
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

const HELP = `mandate watcher: check an agent's record yourself, trusting no one

USAGE
  watcher <command> [options]

COMMANDS
  verify      Verify a stream of receipts (offline checks: well-formed,
              signatures, unbroken chain; +rulebook match with --manifest)
  verify-ann  Verify a stream of announcements, and join full receipt
              bodies to them when supplied (a missing body = withheld data)
  vectors     Run the protocol's golden test vectors (self-test)
  help        Show this text

OPTIONS
  --file <receipts.jsonl>      one receipt per line (verify)
  --manifest <manifest.json>   the agent's rulebook, to check receipts against
  --anns <anns.jsonl>          one announcement per line (verify-ann)
  --bodies <receipts.jsonl>    full receipts to join to announcements
  --json                       emit one JSON object on stdout (for scripts/agents)

EXAMPLES
  # Verify a downloaded record end to end
  watcher verify --file receipts.jsonl --manifest manifest.json

  # Verify announcements and prove no body was withheld
  watcher verify-ann --anns anns.jsonl --bodies receipts.jsonl

  # Machine-readable verdict (exit code still 0/1)
  watcher verify --file receipts.jsonl --json

EXIT CODES
  0 all checks pass · 1 a check failed (named on stderr) · 2 bad usage

Verification rules are normative in spec/PROTOCOL.md. This tool has no
network access, no telemetry, and no configuration.`;

const args = process.argv.slice(2);
const cmd = args[0];
const json = args.includes("--json");

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function emit(obj: Record<string, unknown>): void {
  if (json) console.log(JSON.stringify(obj));
}

function say(line: string): void {
  if (!json) console.log(line);
}

function fail(msg: string, extra: Record<string, unknown> = {}): never {
  emit({ ok: false, error: msg, ...extra });
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function usage(msg: string): never {
  console.error(`✗ ${msg}\n`);
  console.error(HELP);
  process.exit(2);
}

function jsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

await ready();

if (cmd === "vectors") {
  const dir = new URL("../../spec/vectors/", import.meta.url);
  const load = (n: string) => JSON.parse(readFileSync(new URL(n, dir), "utf8"));

  for (const c of load("jcs.json").cases) {
    if (canonicalize(c.input) !== c.canonical) fail(`jcs: ${c.name} canonicalization mismatch`);
    if (hashCanonical(c.input) !== c.blake2b256) fail(`jcs: ${c.name} hash mismatch`);
  }
  say("✓ canonical encoding");
  for (const c of load("hashes.json").cases) {
    if (blake2b256(new TextEncoder().encode(c.input)) !== c.blake2b256) fail(`hash: ${JSON.stringify(c.input)}`);
  }
  say("✓ hashing");
  const { manifest, manifestHash } = load("manifest.json");
  if (hashBody(manifest) !== manifestHash) fail("manifest hash mismatch");
  if (!verifyBodySig(manifest, manifest.owner)) fail("manifest owner signature");
  say("✓ rulebook (manifest) hash + signature");
  const chain = load("chain.json");
  chain.receipts.forEach((r: Receipt, i: number) => {
    if (hashBody(r as object) !== chain.hashes[i]) fail(`chain: receipt #${r.seq} hash mismatch`);
  });
  const verdict = verifyStream(chain.receipts, manifest);
  if (!verdict.ok) fail(`chain: ${verdict.firstFailure!.rule} at seq ${verdict.firstFailure!.seq}`);
  say("✓ receipt chain");
  for (const t of load("merkle.json").trees) {
    if (merkleRoot(t.leaves) !== t.root) fail(`merkle: root n=${t.leafCount}`);
    if (!verifyMerkleProof(t.proof.leaf, t.proof.steps, t.root)) fail(`merkle: proof n=${t.leafCount}`);
  }
  say("✓ checkpoint trees");
  const annVec = load("ann.json");
  const annVerdict = verifyAnnouncementChain(annVec.anns);
  if (!annVerdict.ok) fail(`ann: ${annVerdict.firstFailure!.detail} at seq ${annVerdict.firstFailure!.seq}`);
  annVec.anns.forEach((a: ReceiptAnn, i: number) => {
    if (canonicalBytes(a).length > MAX_STATEMENT_SIZE) fail(`ann #${a.seq} exceeds ${MAX_STATEMENT_SIZE}B`);
    if (!bodyMatchesAnnouncement(chain.receipts[i], a)) fail(`ann #${a.seq} does not match its receipt body`);
  });
  say("✓ announcements");
  emit({ ok: true, command: "vectors" });
  say("all golden vectors pass: this build implements the protocol correctly");
} else if (cmd === "verify") {
  const file = flag("file") ?? usage("verify needs --file <receipts.jsonl>");
  const receipts = jsonl<Receipt>(file);
  const manifestPath = flag("manifest");
  const manifest: Manifest | undefined = manifestPath ? JSON.parse(readFileSync(manifestPath, "utf8")) : undefined;

  const verdict = verifyStream(receipts, manifest);
  for (const r of verdict.results) {
    for (const rule of r.rules) {
      say(`${rule.ok ? "✓" : "✗"} receipt ${r.seq}  ${rule.rule}  ${rule.detail}`);
    }
  }
  emit({
    ok: verdict.ok,
    command: "verify",
    receipts: receipts.length,
    rulesChecked: manifest
      ? ["1-schema", "2-signature", "3-chain-integrity", "9-approval-binding", "8-manifest-consistency"]
      : ["1-schema", "2-signature", "3-chain-integrity", "9-approval-binding"],
    firstFailure: verdict.firstFailure,
  });
  if (!verdict.ok) {
    console.error(`✗ FIRST VIOLATION: rule ${verdict.firstFailure!.rule} at receipt ${verdict.firstFailure!.seq}: ${verdict.firstFailure!.detail}`);
    process.exit(1);
  }
  say(`all ${receipts.length} receipts verify${manifest ? " and match the rulebook" : ""}`);
} else if (cmd === "verify-ann") {
  const annsFile = flag("anns") ?? usage("verify-ann needs --anns <anns.jsonl>");
  const anns = jsonl<ReceiptAnn>(annsFile);

  const verdict = verifyAnnouncementChain(anns);
  for (const a of anns) say(`✓ announcement ${a.seq}  ${a.hash.slice(0, 18)}…`);
  if (!verdict.ok) {
    emit({ ok: false, command: "verify-ann", firstFailure: verdict.firstFailure });
    console.error(`✗ ANNOUNCEMENT CHAIN: ${verdict.firstFailure!.detail} at seq ${verdict.firstFailure!.seq}`);
    process.exit(1);
  }

  const bodiesFile = flag("bodies");
  let joined = 0;
  if (bodiesFile) {
    const bodies = jsonl<Receipt>(bodiesFile);
    const bySeq = new Map(bodies.map((r) => [r.seq, r]));
    for (const a of anns) {
      const body = bySeq.get(a.seq);
      if (!body) fail(`DATA WITHHELD: announced receipt ${a.seq} has no body`, { command: "verify-ann", seq: a.seq });
      if (!bodyMatchesAnnouncement(body, a)) fail(`BODY MISMATCH at receipt ${a.seq}`, { command: "verify-ann", seq: a.seq });
      joined++;
    }
    const bodyVerdict = verifyStream(bodies);
    if (!bodyVerdict.ok) fail(`BODY STREAM: rule ${bodyVerdict.firstFailure!.rule} at receipt ${bodyVerdict.firstFailure!.seq}`);
  }
  emit({ ok: true, command: "verify-ann", announcements: anns.length, bodiesJoined: bodiesFile ? joined : null });
  say(`all ${anns.length} announcements verify${bodiesFile ? ` · every body accounted for` : " (add --bodies to prove nothing is withheld)"}`);
} else if (cmd === "help" || cmd === "--help" || cmd === "-h" || !cmd) {
  console.log(HELP);
  process.exit(cmd ? 0 : 2);
} else {
  usage(`unknown command: ${cmd}`);
}
