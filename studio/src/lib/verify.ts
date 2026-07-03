/**
 * Browser-side verification: injects the spec schemas into @mandate/core,
 * verifies receipt streams, and narrates every check into the transparency
 * console. The glass box renders only what this module verified.
 */
import {
  ready,
  setSchemas,
  verifyStream,
  hashBody,
  type Manifest,
  type Receipt,
  type StreamVerdict,
} from "@mandate/core";
import receiptSchema from "../../../spec/receipt.schema.json";
import checkpointSchema from "../../../spec/checkpoint.schema.json";
import manifestSchema from "../../../spec/manifest.schema.json";
import { log } from "./telemetry";

let initialized: Promise<void> | null = null;

export function initVerifier(): Promise<void> {
  if (!initialized) {
    initialized = (async () => {
      setSchemas({ receipt: receiptSchema, checkpoint: checkpointSchema, manifest: manifestSchema });
      await ready(); // schnorrkel wasm
      log({ kind: "verify", summary: "verifier initialized: spec schemas + sr25519 wasm loaded, all checks run client-side" });
    })();
  }
  return initialized;
}

export async function verifyReceipts(receipts: Receipt[], manifest?: Manifest): Promise<StreamVerdict> {
  await initVerifier();
  const verdict = verifyStream(receipts, manifest);
  log({
    kind: "verify",
    summary: verdict.ok
      ? `verified ${receipts.length} receipts: rules 1-3${manifest ? "+8" : ""} all green`
      : `VIOLATION: rule ${verdict.firstFailure!.rule} at seq ${verdict.firstFailure!.seq} — ${verdict.firstFailure!.detail}`,
    raw: verdict.firstFailure ?? undefined,
    reproduce: "npx @mandate/watcher verify --file receipts.jsonl",
  });
  return verdict;
}

export { hashBody };
export type { Receipt, Manifest, StreamVerdict };
