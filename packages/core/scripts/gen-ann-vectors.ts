/**
 * Additive vector generation: announcements for the ALREADY-COMMITTED
 * chain.json receipts. Never regenerates chain.json — announcements are
 * derived from it, signed with the same dev-only //Alice key.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalBytes } from "../src/jcs.js";
import { buildAnnouncement } from "../src/announce.js";
import { devPair, ready } from "../src/sign.js";
import type { Receipt } from "../src/types.js";

const vectorsDir = join(dirname(fileURLToPath(import.meta.url)), "../../../../spec/vectors");

await ready();
const alice = devPair("//Alice");
const chain = JSON.parse(readFileSync(join(vectorsDir, "chain.json"), "utf8")) as {
  receipts: Receipt[];
  hashes: string[];
};

const anns = chain.receipts.map((r) => buildAnnouncement(r, alice));
anns.forEach((a, i) => {
  if (a.hash !== chain.hashes[i]) throw new Error(`ann hash mismatch at seq ${a.seq}`);
});

writeFileSync(
  join(vectorsDir, "ann.json"),
  JSON.stringify(
    {
      v: 1,
      note: "announcements derived from the committed chain.json; sizes are canonical-byte lengths and must stay <= 512",
      anns,
      sizes: anns.map((a) => canonicalBytes(a).length),
    },
    null,
    2
  ) + "\n"
);
console.log(`wrote spec/vectors/ann.json (sizes: ${anns.map((a) => canonicalBytes(a).length).join(", ")})`);
