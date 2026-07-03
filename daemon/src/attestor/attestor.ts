/**
 * Attestor (§8.5): build receipt → WAL → sign → announce → ack.
 *
 * The statement plane carries only the compact announcement (spec §1a,
 * MAX_STATEMENT_SIZE = 512 bytes); full receipt bodies batch to Bulletin at
 * checkpoint cadence (see checkpointer). The announcement for an action is
 * published BEFORE awaiting the action's finality; txHash lands later via a
 * confirming heartbeat receipt (§5.2).
 */
import { randomBytes } from "node:crypto";
import {
  buildAnnouncement,
  commit,
  hashBody,
  signBody,
  toHex,
  ZERO_HASH,
  type Hex32,
  type Receipt,
  type ReceiptAnn,
} from "@mandate/core";
import type { KeyringPair } from "@polkadot/keyring/types";
import { Wal } from "./wal.js";

/** Statement-plane transport, injected: real statement store in prod
 *  (transports/statement.ts), mock in tests. */
export interface AnnouncementPublisher {
  announce(ann: ReceiptAnn): Promise<void>;
}

export interface ActionInput {
  action: Receipt["action"];
  approval: Receipt["approval"];
  input: unknown;
  output: unknown;
  outputPublic: string | null;
  evidenceCid?: string | null;
}

export interface AttestorConfig {
  agentPair: KeyringPair;
  mandate: { hub: `0x${string}`; id: string };
  model: Receipt["model"];
  policyHash: Hex32;
  auth: Receipt["auth"];
  now?: () => number;
}

export class Attestor {
  constructor(
    private readonly wal: Wal,
    private readonly transport: AnnouncementPublisher,
    private readonly cfg: AttestorConfig
  ) {}

  /** Republish (verbatim) anything the last run wrote but never got acked. */
  async recover(): Promise<number> {
    const pending = this.wal.unacked();
    for (const rec of pending) {
      const ann =
        (rec.ann as ReceiptAnn | undefined) ??
        buildAnnouncement(rec.receipt as unknown as Receipt, this.cfg.agentPair);
      await this.transport.announce(ann);
      this.wal.ack(rec.seq);
    }
    return pending.length;
  }

  async emit(input: ActionInput): Promise<Receipt> {
    const seq = this.wal.nextSeq();
    const prevReceipt = this.wal.lastReceipt();
    const prev: Hex32 = prevReceipt ? hashBody(prevReceipt) : ZERO_HASH;

    const inputSalt = randomBytes(32);
    const outputSalt = randomBytes(32);

    const body: Omit<Receipt, "sig"> = {
      v: "mandate/receipt/1",
      agent: toHex(this.cfg.agentPair.publicKey),
      mandate: this.cfg.mandate,
      seq,
      prev,
      ts: String(this.cfg.now ? this.cfg.now() : Date.now()),
      action: input.action,
      model: this.cfg.model,
      io: {
        inputCommit: commit(inputSalt, input.input),
        outputCommit: commit(outputSalt, input.output),
        outputPublic: input.outputPublic,
      },
      approval: input.approval,
      policyHash: this.cfg.policyHash,
      evidenceCid: input.evidenceCid ?? null,
      auth: this.cfg.auth,
    };
    const receipt = signBody<Receipt>(body, this.cfg.agentPair);
    const ann = buildAnnouncement(receipt, this.cfg.agentPair);

    // WAL before network — crash between the two republishes on restart.
    this.wal.append({
      seq,
      status: "pending",
      receipt: receipt as unknown as Record<string, unknown>,
      ann: ann as unknown as Record<string, unknown>,
      salts: { input: toHex(inputSalt), output: toHex(outputSalt) },
    });
    await this.transport.announce(ann);
    this.wal.ack(seq);
    return receipt;
  }

  /** §5.2 amendment rule: confirm a landed tx via a heartbeat receipt. */
  async confirmTx(seq: string, txHash: Hex32): Promise<Receipt> {
    return this.emit({
      action: { kind: "heartbeat", chain: "local", target: null, valuePlanck: null, callHash: null, txHash: null },
      approval: { band: "n/a", intentHash: null, ownerSig: null, nonce: null, approvedAt: null },
      input: { confirms: { seq, txHash } },
      output: { confirms: { seq, txHash } },
      outputPublic: JSON.stringify({ confirms: { seq, txHash } }),
    });
  }
}
