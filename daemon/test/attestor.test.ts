/**
 * Chaos drills for the attestor path (§10 M3(c)): crash mid-batch, restart,
 * republish from WAL verbatim with no gap; announcement-chain integrity;
 * checkpointer cadence and continuity; Bulletin batch round-trip.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  devPair,
  ready,
  verifyStream,
  verifyAnnouncementChain,
  bodyMatchesAnnouncement,
  canonicalBytes,
  MAX_STATEMENT_SIZE,
  ZERO_HASH,
  type Receipt,
  type ReceiptAnn,
} from "@mandate/core";
import { Wal } from "../src/attestor/wal.js";
import { Attestor, type AnnouncementPublisher } from "../src/attestor/attestor.js";
import { receiptsToJsonl } from "../src/transports/bulletin.js";
import {
  buildCheckpoint,
  shouldCheckpoint,
  CHECKPOINT_EVERY_MS,
} from "../src/checkpointer/checkpointer.js";

await ready();
const pair = devPair("//Alice");

function makeAttestor(walPath: string, published: ReceiptAnn[], failAfter = Infinity) {
  let count = 0;
  const transport: AnnouncementPublisher = {
    async announce(a) {
      if (++count > failAfter) throw new Error("simulated transport crash");
      published.push(a);
    },
  };
  const wal = new Wal(walPath);
  const attestor = new Attestor(wal, transport, {
    agentPair: pair,
    mandate: { hub: "0x1111111111111111111111111111111111111111", id: "1" },
    model: { provider: "local", id: "test-model", weightsHash: null, mode: "open-pinned" },
    policyHash: ("0x" + "ab".repeat(32)) as `0x${string}`,
    auth: { mode: "key", proof: null, ringLocation: null },
    now: () => 1751500800000,
  });
  return { wal, attestor };
}

const action = (): Parameters<Attestor["emit"]>[0] => ({
  action: { kind: "transfer", chain: "paseo-asset-hub", target: null, valuePlanck: null, callHash: null, txHash: null },
  approval: { band: "auto", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
  input: { q: "do the thing" },
  output: { a: "did the thing" },
  outputPublic: "did the thing",
});

test("announcements chain, fit 512B, and join their receipt bodies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const anns: ReceiptAnn[] = [];
  const { attestor, wal } = makeAttestor(join(dir, "m1.wal"), anns);
  const receipts: Receipt[] = [];
  for (let i = 0; i < 5; i++) receipts.push(await attestor.emit(action()));

  assert.equal(anns.length, 5);
  assert.equal(anns[0].prev, ZERO_HASH);
  for (const a of anns) assert.ok(canonicalBytes(a).length <= MAX_STATEMENT_SIZE);
  assert.ok(verifyAnnouncementChain(anns).ok);
  receipts.forEach((r, i) => assert.ok(bodyMatchesAnnouncement(r, anns[i])));

  // the underlying receipt stream stays fully verifiable
  const verdict = verifyStream(receipts);
  assert.ok(verdict.ok, JSON.stringify(verdict.firstFailure));
  wal.close();
});

test("crash mid-batch: restart republishes the WAL announcement VERBATIM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const walPath = join(dir, "m1.wal");
  const anns: ReceiptAnn[] = [];

  // first run: transport dies on the 3rd announce — receipt 3 is in the WAL
  // but never acked
  const run1 = makeAttestor(walPath, anns, 2);
  await run1.attestor.emit(action());
  await run1.attestor.emit(action());
  await assert.rejects(() => run1.attestor.emit(action()));
  const storedAnn = run1.wal.unacked()[0].ann as unknown as ReceiptAnn;
  run1.wal.close();
  assert.equal(anns.length, 2);

  // restart: recover() republishes the stored announcement byte-for-byte
  // (same sig — statement store dedups by content)
  const run2 = makeAttestor(walPath, anns);
  const replayed = await run2.attestor.recover();
  assert.equal(replayed, 1);
  assert.deepEqual(anns[2], storedAnn);

  const next = await run2.attestor.emit(action());
  assert.equal(next.seq, "4"); // seq allocated from WAL, not memory
  assert.ok(verifyAnnouncementChain(anns).ok);
  assert.deepEqual(anns.map((a) => a.seq), ["1", "2", "3", "4"]);
  run2.wal.close();
});

test("bulletin batch: JSONL round-trips and joins announcements by hash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const anns: ReceiptAnn[] = [];
  const { attestor, wal } = makeAttestor(join(dir, "m1.wal"), anns);
  const receipts: Receipt[] = [];
  for (let i = 0; i < 3; i++) receipts.push(await attestor.emit(action()));

  const stored: Uint8Array[] = [];
  const writer = { async storeBatch(b: Uint8Array) { stored.push(b); return "bafy-mock-cid"; } };
  const cid = await writer.storeBatch(receiptsToJsonl(receipts));
  assert.equal(cid, "bafy-mock-cid");

  // a watcher decoding the batch can join every body to its announcement
  const decoded: Receipt[] = new TextDecoder()
    .decode(stored[0])
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  decoded.forEach((r, i) => assert.ok(bodyMatchesAnnouncement(r, anns[i])));
  wal.close();
});

test("checkpoint cadence: 32 receipts or 10 minutes or forced", () => {
  const state = { lastCheckpointedSeq: "0", lastCheckpointAt: 0, prevRoot: ZERO_HASH };
  assert.equal(shouldCheckpoint(state, "0", 1000), false, "nothing pending");
  assert.equal(shouldCheckpoint(state, "31", 1000), false, "31 pending, young");
  assert.equal(shouldCheckpoint(state, "32", 1000), true, "32 pending");
  assert.equal(shouldCheckpoint(state, "1", CHECKPOINT_EVERY_MS), true, "age trigger");
  assert.equal(shouldCheckpoint(state, "1", 1000, true), true, "forced");
  assert.equal(shouldCheckpoint(state, "0", 1000, true), false, "forced but empty");
});

test("checkpoint builds, signs, and enforces contiguity", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const anns: ReceiptAnn[] = [];
  const { attestor, wal } = makeAttestor(join(dir, "m1.wal"), anns);
  const receipts: Receipt[] = [];
  for (let i = 0; i < 3; i++) receipts.push(await attestor.emit(action()));

  const state = { lastCheckpointedSeq: "0", lastCheckpointAt: 0, prevRoot: ZERO_HASH };
  const cp = buildCheckpoint(receipts, state, pair, { hub: "0x1111111111111111111111111111111111111111", id: "1" }, 1751500900000);
  assert.equal(cp.fromSeq, "1");
  assert.equal(cp.toSeq, "3");
  assert.match(cp.root, /^0x[0-9a-f]{64}$/);

  // non-contiguous range must throw
  const stale = { lastCheckpointedSeq: "5", lastCheckpointAt: 0, prevRoot: ZERO_HASH };
  assert.throws(() => buildCheckpoint(receipts, stale, pair, cp.mandate, 0));
  wal.close();
});

test("WAL tolerates a torn trailing line (crash mid-write), rejects interior corruption", async () => {
  const { appendFileSync, readFileSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const walPath = join(dir, "m.wal");
  const anns: ReceiptAnn[] = [];
  const { attestor, wal } = makeAttestor(walPath, anns);
  await attestor.emit(action());
  await attestor.emit(action());
  wal.close();

  // simulate a crash mid-write: append a half-written final line
  appendFileSync(walPath, '{"seq":"3","status":"pen');
  // WAL must still open, recovering the two good records
  const reopened = new Wal(walPath);
  assert.equal(reopened.nextSeq(), "3", "torn last line dropped, seq intact");
  reopened.close();

  // an interior corrupt line is a real corruption → throw
  const good = readFileSync(walPath, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith('{"seq":"3"'));
  writeFileSync(walPath, good[0] + "\nGARBAGE-INTERIOR\n" + good[1] + "\n");
  assert.throws(() => new Wal(walPath), /corrupt at interior/);
});
