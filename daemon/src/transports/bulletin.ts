/**
 * Evidence-plane transport (spec §1a): receipt bodies batch to Bulletin via
 * @parity/product-sdk-cloud-storage. One JSONL blob per checkpoint interval;
 * the CID travels with the checkpoint so watchers join announcement → body
 * by hash. CIDv1, blake2b-256, raw codec — content-addressed by design.
 */
import { CloudStorageClient } from "@parity/product-sdk-cloud-storage";
import { getPolkadotSigner } from "polkadot-api/signer";
import type { KeyringPair } from "@polkadot/keyring/types";
import type { Receipt } from "@mandate/core";

/** Injected into the checkpointer flow; mocked in tests. */
export interface BatchWriter {
  /** Uploads the batch, returns its CID string. */
  storeBatch(bytes: Uint8Array): Promise<string>;
  destroy?(): void;
}

export function receiptsToJsonl(receipts: Receipt[]): Uint8Array {
  return new TextEncoder().encode(receipts.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

export async function createBulletinBatchWriter(pair: KeyringPair): Promise<BatchWriter> {
  // Every store() submits a TransactionStorage.store extrinsic — the session
  // key signs it directly (not through execute(): storage is not
  // value-bearing and must work when spending is exhausted, same rule as
  // checkpoints). Pre-flight: ops must have authorized this account
  // (RUNBOOK §5); checkAuthorization() failure is a hard startup error.
  const signer = getPolkadotSigner(pair.publicKey, "Sr25519", (msg) => pair.sign(msg));
  const client = await CloudStorageClient.create({ environment: "paseo", signer });
  const ss58 = new (await import("@polkadot/keyring")).Keyring({ type: "sr25519" }).encodeAddress(pair.publicKey);
  // Fail CLOSED (audit D4): if the auth check itself errors we must NOT proceed
  // as if authorized — a down auth RPC would otherwise let the daemon believe
  // it can store, then fail later at the point of anchoring evidence.
  let auth;
  try {
    auth = await client.checkAuthorization(ss58);
  } catch (e) {
    throw new Error(`bulletin: could not check authorization for ${ss58} (${String(e).slice(0, 100)}) — refusing to start`);
  }
  if (!auth || !auth.authorized) {
    throw new Error(
      `bulletin: account ${ss58} is not authorized to store — run the authorization step in ops/RUNBOOK.md §5 first`
    );
  }
  return {
    async storeBatch(bytes: Uint8Array): Promise<string> {
      const result = await client.store(bytes).send();
      if (!result.cid) throw new Error("bulletin store returned no CID");
      return result.cid.toString();
    },
  };
}
