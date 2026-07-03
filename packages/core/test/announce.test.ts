import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalBytes } from "../src/jcs.js";
import {
  buildAnnouncement,
  verifyAnnouncementChain,
  bodyMatchesAnnouncement,
  MAX_STATEMENT_SIZE,
  type ReceiptAnn,
} from "../src/announce.js";
import { checkSchema } from "../src/verify.js";
import { devPair, ready } from "../src/sign.js";
import type { Receipt } from "../src/types.js";

const specDir = new URL("../../../../spec/vectors/", import.meta.url);
const load = <T = any>(name: string): T => JSON.parse(readFileSync(new URL(name, specDir), "utf8"));

await ready();
const alice = devPair("//Alice");
const chain = load<{ receipts: Receipt[] }>("chain.json");

test("announcement vectors verify and fit the statement size limit", () => {
  const { anns, sizes } = load<{ anns: ReceiptAnn[]; sizes: number[] }>("ann.json");
  anns.forEach((a, i) => {
    assert.equal(canonicalBytes(a).length, sizes[i]);
    assert.ok(sizes[i] <= MAX_STATEMENT_SIZE, `ann #${a.seq} is ${sizes[i]}B`);
    assert.ok(checkSchema(a).ok, `schema #${a.seq}`);
  });
  const verdict = verifyAnnouncementChain(anns);
  assert.ok(verdict.ok, JSON.stringify(verdict.firstFailure));
  anns.forEach((a, i) => assert.ok(bodyMatchesAnnouncement(chain.receipts[i], a)));
});

test("announcements rebuild deterministically from receipts (hash/prev)", () => {
  const anns = chain.receipts.map((r) => buildAnnouncement(r, alice));
  const committed = load<{ anns: ReceiptAnn[] }>("ann.json").anns;
  anns.forEach((a, i) => {
    assert.equal(a.hash, committed[i].hash);
    assert.equal(a.prev, committed[i].prev);
  });
});

test("adversarial: suppressed announcement is a gap; forked prev is a fork", () => {
  const anns = load<{ anns: ReceiptAnn[] }>("ann.json").anns;

  const gapped = [...anns.slice(0, 2), ...anns.slice(3)];
  const gap = verifyAnnouncementChain(gapped);
  assert.equal(gap.ok, false);
  assert.match(gap.firstFailure!.detail, /SEQ GAP/);

  const forked = structuredClone(anns);
  forked[3] = buildAnnouncement({ ...chain.receipts[3], prev: ("0x" + "22".repeat(32)) as any }, alice);
  const fork = verifyAnnouncementChain(forked);
  assert.equal(fork.ok, false);
  assert.match(fork.firstFailure!.detail, /CHAIN FORK/);
});

test("adversarial: body swap fails the announcement join", () => {
  const anns = load<{ anns: ReceiptAnn[] }>("ann.json").anns;
  const tampered = structuredClone(chain.receipts[1]);
  tampered.io.outputPublic = "evil";
  assert.equal(bodyMatchesAnnouncement(tampered, anns[1]), false);
});
