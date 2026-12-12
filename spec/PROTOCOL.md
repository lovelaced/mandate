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
7. **Protocol strings** — `mandate/receipt/1`, `mandate/receipt-ann/1`,
   `mandate/checkpoint/1`, `mandate/manifest/1`, `mandate/negotiation/1`,
   `mandate/approval-request/1`, `mandate/approval/1`. Version bumps are
   whole-number and breaking; verifiers reject unknown versions loudly.
   (The two approval strings are reserved. Approvals travel through the
   contract instead, see §6, so no object carries them today.)
8. **Amounts** — protocol objects carry amounts in planck, the chain's
   smallest native unit (`valuePlanck`). `MandateHub` counts in the unit
   pallet-revive gives contracts: planck × the runtime constant
   `Revive.NativeToEthRatio` (10^8 on Asset Hub). A client multiplies by that
   ratio every amount it passes to the contract as an argument (a payment
   value, a cap) and divides every amount it reads back. The value attached
   to a call, such as the budget that funds a mandate, is native planck; the
   pallet scales it.

## 1a. Transport mapping (normative — no ETH RPC anywhere)

All chain access is substrate-native via polkadot-api over WebSocket; the
Ethereum JSON-RPC shim is not used by any component, ever.

| Concern | Mechanism |
|---|---|
| Contract reads (`canExecute`, mandate state) | `ReviveApi.call` dry-runs via `@parity/product-sdk-contracts` `.query()` — free, no signer |
| Contract writes (`execute`, `pause`, `revoke`, …) | `Revive.call` extrinsics. The daemon signs with its session key. The owner's phone signs with its **product account** for the Mandate mini app (`@parity/product-sdk-signer` inside the Polkadot app; `@parity/product-sdk-terminal` from a paired computer), extension version 1, with fees paid from the app's smart contract allowance (PGAS) |
| Contract deployment | `Revive.instantiate_with_code` extrinsic with resolc-compiled PolkaVM bytecode (see ops/RUNBOOK.md §2; no SDK deploy helper yet) |
| Receipt liveness | Statement store (`@parity/product-sdk-statement-store`): **announcements only** — `MAX_STATEMENT_SIZE` is 512 bytes and a full receipt does not fit. Daemon = local mode with a `StatementSignerWithKey`; studio = host mode in-container |
| Receipt bodies + manifests + evidence | Bulletin via `@parity/product-sdk-cloud-storage` (`store()` builder, CIDv1 blake2b-256). In-container reads via host preimage (`fetchBytes`); standalone watchers read via their own gateway/full-node path |
| Permanence | `MandateHub.checkpoint()` on Asset Hub, as before |

### Receipt announcement — `mandate/receipt-ann/1`

The statement plane carries a compact, self-contained announcement per
receipt (~410 bytes canonical, within the 512-byte limit with headroom):

```json
{
  "v": "mandate/receipt-ann/1",
  "agent": "0x… session public key",
  "seq": "u64 string",
  "hash": "0x… blake2b256(JCS(receipt minus sig)) — the hash-chain link",
  "prev": "0x… previous receipt hash (64 zeros for seq 1)",
  "sig": "0x… session-key signature per §1.3"
}
```

Announcements form the same hash chain as the receipts themselves (`hash` /
`prev` are the receipt-chain values, so gap and fork detection work on
announcements alone). Full receipt bodies are batched to Bulletin: every
checkpoint interval the daemon uploads the JSONL of the covered range and
publishes its CID; watchers join announcement → body by hash. A watcher that
sees an announcement whose body never becomes fetchable treats it as a
data-withholding violation and says so — the checkpoint on Hub still pins
the operator to the announced hash.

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
| 9 | Approval binding. A receipt in the `approved` band names its approval: `nonce` + `intentHash` + `approvedAt` always; `ownerSig` null for a contract request (§6), set for `executeWithApproval`. On-chain, `RequestPaid(id, nonce, intentHash)` (or `ApprovedExecution`) exists in the confirmed transaction. Other bands carry no approval fields | shape: yes; on-chain event: needs Hub |

Out of scope, rendered as such: semantic output quality; faithfulness of
`closed-api` outputs; actions outside the mandate (no authority exists there).

## 6. Linked phones and approval requests (normative)

A payment in the approval band (`canExecute` → 1) is asked for, not signed for.

**Phones.** The owner links up to four phone accounts to a mandate (in
practice, the Polkadot app's product account for the Mandate mini app,
`//product//mandateapp.paseo/0`). A linked phone may approve or decline a
request, `pause`, and `revoke` (the sweep still goes to the owner). It may
not unpause, change caps or the allowed list, or link phones.

- Invite: the owner's computer makes a throwaway secp256k1 key and calls
  `invitePhone(id, inviteKey, deadline)` (deadline at most one day ahead). The
  phone calls `acceptPhone(id, sig)` from its own account, where `sig` is the
  invite key's EIP-191 personal signature over
  `phoneInviteDigest = keccak256(abi.encode("mandate/phone-invite/1", hub, chainId, id, phone))`.
  The invite is single-use, and a copied transaction is useless to any other
  account because the digest names the sender.
- `linkPhone(id, phone)` and `unlinkPhone(id, phone)` are owner-only.
  The session key can never be a phone.

**Requests.** One per mandate at a time.

1. The session key calls `requestApproval(id, target, value, data, window)`
   (window 1 s to 1 h). The contract numbers it (1, 2, 3, …) and sets
   `deadline = now + window`. It checks the approval cap and the allowed list
   now and again at payment.
2. A phone or the owner calls `approveRequest(id, number)` or
   `declineRequest(id, number)` before the deadline. Approval sets
   `payBy = now + 10 minutes`, so an answer in the last seconds can still be
   paid. A decline may also withdraw an approval not yet paid.
3. The session key calls `executeApproved(id, data)` before `payBy`; `data`
   must hash to the request's `dataHash`. The request is marked paid before
   money moves, and `RequestPaid(id, number, requestHash)` is emitted.
4. `withdrawRequest(id)` (session key), rotating the session key, and
   unlinking a phone cancel an open or approved request.

`requestHash = keccak256(abi.encode(hub, chainId, id, number, target, value, dataHash, deadline))`.
`approvalRequestOf(id)` returns the request with an effective state, where
an open request past its deadline, or an approved one past `payBy`, reads as
expired.

**Receipts.** Opening a request writes a `heartbeat` receipt whose
`outputPublic` begins `approval request Nº`. A paid request's `transfer`
receipt carries `approval = { band: "approved", nonce: <number>,
intentHash: <requestHash>, ownerSig: null, approvedAt: <when the agent saw
the approval> }`. A declined, cancelled or expired request writes a refusal
receipt saying which (§2). No new object or schema version is needed.

## 5. Decisions record (week-1 open items)

| # | Decision | Status |
|---|---|---|
| 13.1 | Alias provisioning path on Paseo People | **open** — build behind interface, `key` mode default |
| 13.2 | Bulletin authorization mechanics | **partially decided**: `CloudStorageClient.checkAuthorization()` / `estimateAuthorization()` pre-flight; `authorizePreimage()` enables fee-free unsigned stores of pre-authorized content. Remaining ops task: who grants account authorization on Paseo |
| 13.3 | Statement channel derivation inputs | **decided by SDK surface**: `StatementStoreClient({appName})` hashes appName as topic1; per-agent routing via `topic2 = <agent pubkey hex>`; `createTopic`/`createChannel` from the pinned SDK. Receipts ride as `mandate/receipt-ann/1` announcements (512-byte statement limit — see §1a) |
| 13.4 | TaskEscrow.claim routing | **decided**: claim accepted from the mandate's sessionKey or via `MandateHub.execute`; mandate liveness checked in-escrow |
| 13.5 | Naming/trademark | open |
| 13.9 | How the owner approves from a phone | **decided** (December 2026): through the contract, not a relayed signature. The agent opens a numbered request; the owner's phone answers with a transaction from its own product account in the Polkadot app, which the contract checks as the sender (§6). Reasons: the app signs sr25519 only, so it can't produce the ECDSA signature `executeWithApproval` checks; the app sponsors fees for Revive calls, so the phone needs no PAS; and the chain is the one place both sides can read without a server. Validated on a chopsticks fork of `next-asset-hub-paseo` (testing/src/revive-e2e.ts). `executeWithApproval` stays for owners with an ECDSA key |
| 13.6 | Owner-approval signature scheme in `executeWithApproval` | **decided and VALIDATED on-chain** (chopsticks fork of `next-asset-hub-paseo` specVersion 2000033): ECDSA over EIP-191 prefixed digest `keccak256(abi.encode(id, target, value, keccak256(data), nonce, deadline, address(this), block.chainid))`, recovered against an owner-registered **`approvalSignerOf[id]`** key (`setApprovalSigner`; defaults to owner). Rationale: an sr25519 owner's mapped H160 has no recoverable ECDSA key, so the owner's app generates a dedicated secp256k1 approval key and registers it. `ecrecover` confirmed working on pallet-revive; replay confirmed rejected. sr25519-precompile path would be `mandate/approval/2`. |
| 13.10 | Who decides an AI agent's payments | **decided** (December 2026): the model proposes, the contract decides. `mandated chat` gives the model tools to read the mandate and to pay through `execute`, and nothing else: no tool approves, declines, unpauses, changes limits, links phones or revokes, so no conversation can talk it past the leash. A payment in the approval band opens a request like any other, answered only by a linked phone or the owner key. The rulebook must name the model that runs (receipts repeat it and rule 8 checks they match), so chat refuses to start otherwise. The model's one-line reason for a payment goes in the receipt's committed input, private unless disclosed. |
| 13.7 | Non-host browser login tier | open |
| 13.8 | Bulletin vs bulletin-next instance | open |
