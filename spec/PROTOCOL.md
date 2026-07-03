# Mandate protocol — normative specification

Version: `mandate/*/1`. This document is the root of truth. When code and this
document disagree, the code is wrong. Schemas live beside this file; golden
vectors live in `spec/vectors/` and every implementation must pass them in CI.

## 1. Conventions (normative)

1. **Canonical encoding** — RFC 8785 (JSON Canonicalization Scheme). Every
   signed or hashed object is a JSON object canonicalized per JCS before
   hashing/signing. All protocol numbers are carried as JSON **strings**
   (u64/u128 as decimal strings), so JCS number serialization edge cases do
   not arise in protocol objects — but implementations must still be fully
   JCS-correct (vectors include number cases).
2. **Hash** — blake2b-256. Rendered `0x` + 64 lowercase hex chars.
3. **Signatures** — sr25519 by the session key (owner key for manifests).
   Signed message = `blake2b256(JCS(body))` where `body` is the object with
   its `sig` field removed. Rendered `0x` + 128 lowercase hex chars.
4. **Identifiers** — accounts are `0x` + 64-hex public keys in protocol
   objects; UIs render SS58. Contract addresses are H160 EIP-55. Every
   `*Cid` field is accompanied by the corresponding `*Hash`
   (blake2b-256 of content).
5. **Sequence numbers** — u64 decimal strings, starting `"1"`. Genesis
   `prev` is 64 zero hex chars (`0x000…0`).
6. **Timestamps** — Unix milliseconds as strings. Informational only; no
   verification rule depends on wall-clock honesty.
7. **Protocol strings** — `mandate/receipt/1`, `mandate/checkpoint/1`,
   `mandate/manifest/1`, `mandate/negotiation/1`,
   `mandate/approval-request/1`, `mandate/approval/1`. Version bumps are
   whole-number and breaking; verifiers reject unknown versions loudly.

## 2. Objects

Schemas: `receipt.schema.json`, `manifest.schema.json`,
`checkpoint.schema.json`. Prose semantics follow the implementation plan
(§5.1–§5.6); notable normative points:

- **Receipt immutability / txHash amendment** — receipts are emitted with
  `txHash: null` at submission time; once known, a follow-up receipt of
  `kind: "heartbeat"` carries `{"confirms": {"seq": "N", "txHash": "0x…"}}`
  in `io.outputPublic`. Receipts are never edited, only appended.
- **Commitments** — `io.inputCommit = blake2b256(salt32 || JCS(input))`,
  same for output. Salts are 32 random bytes, stored (encrypted) in the WAL.
- **Refusals are receipts** — every rejected intent (policy gate, owner
  denial, approval timeout) produces a receipt with `txHash: null` and the
  reason in `outputPublic`.

## 3. Merkle checkpoints (normative)

Leaves are receipt hashes for `fromSeq..=toSeq` in order. Parent =
`blake2b256(left32 || right32)`. An odd node at any level is **duplicated**
("duplicate-last"). A single leaf's root is the leaf itself.
Cadence: every 32 receipts or 10 minutes, whichever first; forced on pause,
revoke, task-submit, clean shutdown. Each checkpoint is published as a
statement and anchored on-chain via `MandateHub.checkpoint()`.

## 4. Verification rules (watchers)

Per receipt, in order; the first failure names the rule:

| # | Rule | Offline-checkable |
|---|---|---|
| 1 | Schema: parses, `v` known, fields well-formed | yes |
| 2 | Signature over `blake2b256(JCS(body minus sig))` vs `agent` | yes |
| 3 | Chain integrity: `seq == prev.seq + 1`, `prev == hash(prevReceipt)` | yes |
| 4 | Mandate binding: on Hub, sessionKey matches, not revoked, `policyHash == manifestHash` | needs Hub |
| 5 | Personhood: alias proof verifies, or visible "key-mode" downgrade | needs People |
| 6 | Action anchoring: tx exists, calldata hashes to `callHash` | needs chain |
| 7 | Checkpoint inclusion: Merkle path to `root`, root matches on-chain record | path: yes; anchor: needs Hub |
| 8 | Manifest consistency: receipt `model.*` equals manifest's; `evidenceCid` passes `verifyStored()` | partial |
| 9 | Approval binding: ownerSig verifies, intentHash recomputes, on-chain `ApprovedExecution` exists; auto-band within caps/allowlist | partial |

Out of scope, rendered as such: semantic output quality; faithfulness of
`closed-api` outputs; actions outside the mandate (no authority exists there).

## 5. Decisions record (week-1 open items)

| # | Decision | Status |
|---|---|---|
| 13.1 | Alias provisioning path on Paseo People | **open** — build behind interface, `key` mode default |
| 13.2 | Bulletin authorization mechanics | **open** — ops task, see ops/RUNBOOK.md |
| 13.3 | Statement channel derivation inputs | **open** — record when SDK integration lands |
| 13.4 | TaskEscrow.claim routing | **decided**: claim accepted from the mandate's sessionKey or via `MandateHub.execute`; mandate liveness checked in-escrow |
| 13.5 | Naming/trademark | open |
| 13.6 | Owner-approval signature scheme in `executeWithApproval` | **decided v1**: ECDSA (secp256k1) from the owner's mapped H160 account, EIP-191 prefixed digest `keccak256(abi.encode(id, target, value, keccak256(data), nonce, deadline, address(this), block.chainid))`. sr25519-precompile path re-evaluated when Revive exposes it; would be `mandate/approval/2`. |
| 13.7 | Non-host browser login tier | open |
| 13.8 | Bulletin vs bulletin-next instance | open |
