import { blake2b } from "@noble/hashes/blake2.js";
import { fromHex, toHex, type Hex32 } from "./hash.js";

/**
 * Checkpoint Merkle tree (normative, spec/PROTOCOL.md §3):
 * leaves are receipt hashes in seq order; parent = blake2b256(left || right);
 * odd node at any level is duplicated ("duplicate-last");
 * a single leaf's root is the leaf itself.
 *
 * SECURITY NOTE (audit Core4): this tree does NOT domain-separate leaves from
 * internal nodes (no RFC-6962 0x00/0x01 prefix), so `verifyMerkleProof` alone
 * is second-preimage-weak — a crafted (leaf, proof) can target the same root
 * by promoting an internal node to a "leaf". It is therefore NOT a standalone
 * trust anchor. The sole protocol consumer, `checkCheckpointInclusion`,
 * independently recomputes the whole root from the full ordered range AND
 * checks the leaf count and the leaf's position against hashBody(receipt), so
 * the proof is never the only thing trusted. Any other caller of the bare
 * `verifyMerkleProof` MUST wrap it in the same count/position/recompute checks.
 */

function parent(left: Uint8Array, right: Uint8Array): Uint8Array {
  const joined = new Uint8Array(64);
  joined.set(left, 0);
  joined.set(right, 32);
  return blake2b(joined, { dkLen: 32 });
}

export function merkleRoot(leaves: Hex32[]): Hex32 {
  if (leaves.length === 0) throw new Error("merkle: no leaves");
  let level = leaves.map(fromHex);
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i]; // duplicate-last
      next.push(parent(left, right));
    }
    level = next;
  }
  return toHex(level[0]) as Hex32;
}

export interface MerkleProofStep {
  sibling: Hex32;
  /** Position of the sibling relative to the running hash. */
  side: "left" | "right";
}

export function merkleProof(leaves: Hex32[], index: number): MerkleProofStep[] {
  if (index < 0 || index >= leaves.length) throw new Error("merkle: index out of range");
  let level = leaves.map(fromHex);
  let i = index;
  const proof: MerkleProofStep[] = [];
  while (level.length > 1) {
    const isLeft = i % 2 === 0;
    const siblingIdx = isLeft ? Math.min(i + 1, level.length - 1) : i - 1;
    proof.push({
      sibling: toHex(level[siblingIdx]) as Hex32,
      side: isLeft ? "right" : "left",
    });
    const next: Uint8Array[] = [];
    for (let j = 0; j < level.length; j += 2) {
      const left = level[j];
      const right = j + 1 < level.length ? level[j + 1] : level[j];
      next.push(parent(left, right));
    }
    level = next;
    i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyMerkleProof(leaf: Hex32, proof: MerkleProofStep[], root: Hex32): boolean {
  let running = fromHex(leaf);
  for (const step of proof) {
    const sib = fromHex(step.sibling);
    running = step.side === "right" ? parent(running, sib) : parent(sib, running);
  }
  return toHex(running) === root;
}
