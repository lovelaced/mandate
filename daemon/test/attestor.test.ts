/**
 * Chaos drills for the attestor path (§10 M3(c)): crash mid-batch, restart,
 * republish from WAL with no gap; plus checkpointer cadence and continuity.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devPair, ready, verifyStream, ZERO_HASH, type Receipt } from "@mandate/core";
import { Wal } from "../src/attestor/wal.js";
import { Attestor, type StatementPublisher } from "../src/attestor/attestor.js";
import {
  buildCheckpoint,
  shouldCheckpoint,
  CHECKPOINT_EVERY_MS,
} from "../src/checkpointer/checkpointer.js";

await ready();
const pair = devPair("//Alice");

function makeAttestor(walPath: string, published: Receipt[], failAfter = Infinity) {
  let count = 0;
  const transport: StatementPublisher = {
    async publish(r) {
      if (++count > failAfter) throw new Error("simulated transport crash");
      published.push(r);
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

const action = (kind: "transfer" | "heartbeat" = "transfer"): Parameters<Attestor["emit"]>[0] => ({
  action: { kind, chain: "paseo-asset-hub", target: null, valuePlanck: null, callHash: null, txHash: null },
  approval: { band: "auto", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
  input: { q: "do the thing" },
  output: { a: "did the thing" },
  outputPublic: "did the thing",
});

test("receipts chain correctly and verify", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const published: Receipt[] = [];
  const { attestor } = makeAttestor(join(dir, "m1.wal"), published);
  for (let i = 0; i < 5; i++) await attestor.emit(action());
  assert.equal(published.length, 5);
  assert.equal(published[0].prev, ZERO_HASH);
  const verdict = verifyStream(published);
  assert.ok(verdict.ok, JSON.stringify(verdict.firstFailure));
});

test("crash mid-batch: restart republishes from WAL, no gap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wal-"));
  const walPath = join(dir, "m1.wal");
  const published: Receipt[] = [];

  // first run: transport dies on the 3rd publish — receipt 3 is in the WAL
  // but never acked
  const run1 = makeAttestor(walPath, published, 2);
  await run1.attestor.emit(action());
  await run1.attestor.emit(action());
  await assert.rejects(() => run1.attestor.emit(action()));
  run1.wal.close();
  assert.equal(published.length, 2);

  // restart: recover() republishes the unacked receipt verbatim
  const run2 = makeAttestor(walPath, published);
  const replayed = await run2.attestor.recover();
  assert.equal(replayed, 1);
  const next = await run2.attestor.emit(action());
  assert.equal(next.seq, "4"); // seq allocated from WAL, not memory

  const verdict = verifyStream(published);
  assert.ok(verdict.ok, JSON.stringify(verdict.firstFailure));
  assert.deepEqual(published.map((r) => r.seq), ["1", "2", "3", "4"]);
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
  const published: Receipt[] = [];
  const { attestor } = makeAttestor(join(dir, "m1.wal"), published);
  for (let i = 0; i < 3; i++) await attestor.emit(action());

  const state = { lastCheckpointedSeq: "0", lastCheckpointAt: 0, prevRoot: ZERO_HASH };
  const cp = buildCheckpoint(published, state, pair, { hub: "0x1111111111111111111111111111111111111111", id: "1" }, 1751500900000);
  assert.equal(cp.fromSeq, "1");
  assert.equal(cp.toSeq, "3");
  assert.match(cp.root, /^0x[0-9a-f]{64}$/);

  // non-contiguous range must throw
  const stale = { lastCheckpointedSeq: "5", lastCheckpointAt: 0, prevRoot: ZERO_HASH };
  assert.throws(() => buildCheckpoint(published, stale, pair, cp.mandate, 0));
});
