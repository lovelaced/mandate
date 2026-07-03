/**
 * Checkpointer (§5.3, §8.6): every 32 receipts or 10 minutes, whichever
 * first; forced on pause, revoke, task-submit, clean shutdown. The on-chain
 * anchor call is injected — it must go through the session key directly,
 * never through execute() (it has to work when spending is exhausted).
 */
import {
  hashBody,
  merkleRoot,
  signBody,
  toHex,
  ZERO_HASH,
  type Checkpoint,
  type Hex32,
  type Receipt,
} from "@mandate/core";
import type { KeyringPair } from "@polkadot/keyring/types";

export const CHECKPOINT_EVERY_RECEIPTS = 32;
export const CHECKPOINT_EVERY_MS = 10 * 60 * 1000;

export interface CheckpointAnchor {
  /** MandateHub.checkpoint(id, root, fromSeq, toSeq) via session key. */
  anchor(cp: Checkpoint): Promise<void>;
  publishStatement(cp: Checkpoint): Promise<void>;
}

export interface CheckpointerState {
  lastCheckpointedSeq: string; // "0" = nothing checkpointed yet
  lastCheckpointAt: number;
  prevRoot: Hex32;
}

export function shouldCheckpoint(
  state: CheckpointerState,
  currentSeq: string,
  now: number,
  forced = false
): boolean {
  const pending = BigInt(currentSeq) - BigInt(state.lastCheckpointedSeq);
  if (pending <= 0n) return false;
  if (forced) return true;
  if (pending >= BigInt(CHECKPOINT_EVERY_RECEIPTS)) return true;
  return now - state.lastCheckpointAt >= CHECKPOINT_EVERY_MS;
}

export function buildCheckpoint(
  receipts: Receipt[], // contiguous, fromSeq..=toSeq
  state: CheckpointerState,
  pair: KeyringPair,
  mandate: Checkpoint["mandate"],
  now: number
): Checkpoint {
  if (receipts.length === 0) throw new Error("checkpoint: empty range");
  const fromSeq = receipts[0].seq;
  const toSeq = receipts[receipts.length - 1].seq;
  if (BigInt(fromSeq) !== BigInt(state.lastCheckpointedSeq) + 1n) {
    throw new Error(`checkpoint: fromSeq ${fromSeq} not contiguous with last ${state.lastCheckpointedSeq}`);
  }
  const leaves = receipts.map((r) => hashBody(r as unknown as Record<string, unknown>));
  const body: Omit<Checkpoint, "sig"> = {
    v: "mandate/checkpoint/1",
    agent: toHex(pair.publicKey),
    mandate,
    fromSeq,
    toSeq,
    root: merkleRoot(leaves),
    prevRoot: state.prevRoot ?? ZERO_HASH,
    ts: String(now),
  };
  return signBody<Checkpoint>(body, pair);
}
