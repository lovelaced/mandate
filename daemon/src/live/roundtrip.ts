/**
 * Live round-trip against Paseo — the first time Mandate protocol objects
 * touch the real network. Interactive: prints a pairing QR for the Polkadot
 * app, then asks the phone to approve two allowance slots.
 *
 * What it proves, in order:
 *   1. QR pairing (terminal adapter, statement-store WebSocket transport)
 *   2. Statement-store allowance via the paired wallet
 *   3. A real mandate/receipt-ann/1 published as a statement and received
 *      back through a live subscription, verifying on arrival
 *   4. Bulletin allowance via the paired wallet + a small store() with CID
 *      verification (verifyStored)
 *
 * Run: node daemon/dist/src/live/roundtrip.js
 */
import {
  createTerminalAdapter,
  renderQrCode,
  waitForSessions,
  getStatementStoreProver,
  getBulletinSigner,
  hasStatementStoreAllowance,
  hasBulletinAllowance,
  SS_PASEO_STABLE_STAGE_ENDPOINTS,
} from "@parity/product-sdk-terminal";
import { createLazyClient, createPapiStatementStoreAdapter } from "@novasamatech/statement-store";
import { getWsProvider } from "@polkadot-api/ws-provider";
import { blake2b } from "@noble/hashes/blake2.js";
import {
  buildAnnouncement,
  canonicalBytes,
  devPair,
  ready,
  verifyAnnouncementChain,
  type Receipt,
  type ReceiptAnn,
} from "@mandate/core";
import { readFileSync } from "node:fs";

const APP_ID = "mandate";
const step = (n: string, msg: string) => console.log(`\n[${n}] ${msg}`);
const ok = (msg: string) => console.log(`  ✓ ${msg}`);

await ready();

// ---------------------------------------------------------------- 1. pair
step("1/4", `connecting terminal adapter (${SS_PASEO_STABLE_STAGE_ENDPOINTS.join(", ")})`);
const adapter = createTerminalAdapter({ appId: APP_ID });

let sessions = await waitForSessions(adapter);
if (sessions.length === 0) {
  console.log("  no stored session — starting QR pairing. Scan with the Polkadot app:");
  const unsub = adapter.sso.pairingStatus.subscribe((status) => {
    if (status.step === "pairing") {
      renderQrCode(status.payload).then((qr) => {
        console.log(qr);
        console.log(`  (payload: ${status.payload.slice(0, 60)}…)`);
      });
    } else if (status.step === "pairingError") {
      console.error(`  pairing error: ${status.message}`);
    }
  });
  const result = await adapter.sso.authenticate();
  unsub();
  result.match(
    (session) => ok(`paired: session ${session ? "established" : "cancelled"}`),
    (err) => {
      throw err;
    }
  );
  sessions = await waitForSessions(adapter);
}
if (sessions.length === 0) throw new Error("no session after pairing");
ok(`session live (${sessions.length} paired)`);

// ------------------------------------------------- 2. statement allowance
step("2/4", "statement-store allowance");
if (!(await hasStatementStoreAllowance(adapter, APP_ID))) {
  console.log("  no cached allowance — CHECK YOUR PHONE: approve the statement-store slot");
}
const prover = await getStatementStoreProver(adapter, APP_ID);
ok("statement prover acquired");

// --------------------------------------- 3. announce + subscribe round-trip
step("3/4", "publish a real receipt announcement and receive it back");
const lazyClient = createLazyClient(getWsProvider([...SS_PASEO_STABLE_STAGE_ENDPOINTS]));
const store = createPapiStatementStoreAdapter(lazyClient);

// A REAL announcement: golden-vector receipt #1, re-announced by //Alice.
// (Protocol objects are self-verifying — the network is just carriage.)
const chain = JSON.parse(readFileSync(new URL("../../../../spec/vectors/chain.json", import.meta.url), "utf8"));
const ann: ReceiptAnn = buildAnnouncement(chain.receipts[0] as Receipt, devPair("//Alice"));
const annBytes = canonicalBytes(ann);
console.log(`  announcement seq ${ann.seq}, ${annBytes.length} bytes canonical`);

const topicBytes = blake2b(new TextEncoder().encode(`${APP_ID}/receipt-ann/1`), { dkLen: 32 });
const toHex = (b: Uint8Array) => ("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")) as `0x${string}`;

const received = new Promise<ReceiptAnn>((resolve) => {
  store.subscribeStatements({ matchAny: [topicBytes] }, (page) => {
    for (const s of page.statements) {
      if (!s.data) continue;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(s.data));
        if (parsed?.v === "mandate/receipt-ann/1" && parsed.hash === ann.hash) resolve(parsed);
      } catch {
        /* other apps' statements on shared infra — ignore */
      }
    }
  });
});

const statement = {
  topics: [toHex(topicBytes)],
  data: annBytes,
  // channel keeps last-write-wins semantics per agent
  channel: toHex(blake2b(new TextEncoder().encode(`${APP_ID}/${ann.agent}`), { dkLen: 32 })),
};
const signed = await prover.generateMessageProof(statement).match(
  (s) => s,
  (e) => {
    throw e;
  }
);
await store.submitStatement(signed).match(
  () => ok("statement accepted by the store"),
  (e) => {
    throw new Error(`submit failed: ${e.constructor.name}: ${e.message}`);
  }
);

const echoed = await Promise.race([
  received,
  new Promise<never>((_, rej) => setTimeout(() => rej(new Error("subscription timeout (30s)")), 30_000)),
]);
const verdict = verifyAnnouncementChain([echoed]);
if (!verdict.ok) throw new Error(`echoed announcement failed verification: ${verdict.firstFailure?.detail}`);
ok(`announcement received back via live subscription and VERIFIES (sig + genesis prev)`);

// -------------------------------------------------------- 4. bulletin store
step("4/4", "bulletin store + verifyStored");
if (!(await hasBulletinAllowance(adapter, APP_ID))) {
  console.log("  no cached allowance — CHECK YOUR PHONE: approve the Bulletin slot");
}
const bulletinSigner = await getBulletinSigner(adapter, APP_ID);
ok("bulletin signer acquired");

const { CloudStorageClient } = await import("@parity/product-sdk-cloud-storage");
const cloud = await CloudStorageClient.create({ environment: "paseo", signer: bulletinSigner });
const batch = new TextEncoder().encode(
  chain.receipts.map((r: Receipt) => JSON.stringify(r)).join("\n") + "\n"
);
console.log(`  storing the 5-receipt golden batch (${batch.length} bytes)…`);
const result = await cloud.store(batch).send();
if (!result.cid) throw new Error("no CID returned");
ok(`stored: CID ${result.cid.toString()} at block ${result.blockNumber}`);
const entry = await cloud.verifyStored(result.cid.toString(), { block: result.blockNumber! });
ok(`verifyStored: ${entry ? "confirmed on-chain" : "NOT FOUND"}`);

console.log("\n══ live round-trip complete ══");
console.log(`  statement endpoints : ${SS_PASEO_STABLE_STAGE_ENDPOINTS.join(", ")}`);
console.log(`  announcement hash   : ${ann.hash}`);
console.log(`  batch CID           : ${result.cid.toString()}`);
console.log("  record these in spec/VERSIONS.md + ops/RUNBOOK.md §4-5");

await adapter.destroy();
process.exit(0);
