/**
 * Write-ahead log (§8.5): append-only JSONL, fsync per record, one file per
 * mandate. Sequence numbers are allocated from the WAL, never from memory;
 * on restart, unacked entries are republished verbatim.
 *
 * Encryption at rest (xchacha over the salt/raw-IO fields) rides on top of
 * this module via the record payload — the WAL itself is a durability
 * primitive and stays codec-agnostic.
 */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

export interface WalRecord {
  seq: string;
  status: "pending" | "acked";
  receipt: Record<string, unknown>;
  /** the signed statement-plane announcement, replayed VERBATIM on recovery
   *  (rebuilding would re-sign and defeat statement-store dedup) */
  ann?: Record<string, unknown>;
  /** hex-encoded 32-byte salts for io commitments (encrypted upstream) */
  salts?: { input: string; output: string };
}

export class Wal {
  private fd: number;
  private records: WalRecord[] = [];
  private acked = new Set<string>();

  constructor(private readonly path: string) {
    if (existsSync(path)) {
      for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.trim()) continue;
        const rec = JSON.parse(line);
        if (rec.op === "ack") {
          this.acked.add(rec.seq);
        } else {
          this.records.push(rec as WalRecord);
        }
      }
    }
    this.fd = openSync(path, "a");
  }

  /** Next sequence number, derived from the log — never from memory. */
  nextSeq(): string {
    const last = this.records.at(-1);
    return last ? (BigInt(last.seq) + 1n).toString() : "1";
  }

  lastReceipt(): Record<string, unknown> | null {
    return this.records.at(-1)?.receipt ?? null;
  }

  /** Durably append a receipt before it is signed off to the network. */
  append(record: WalRecord): void {
    const expected = this.nextSeq();
    if (record.seq !== expected) {
      throw new Error(`WAL: seq ${record.seq} != expected ${expected}`);
    }
    this.writeLine(JSON.stringify(record));
    this.records.push(record);
  }

  /** Mark a receipt accepted by the statement store. */
  ack(seq: string): void {
    this.writeLine(JSON.stringify({ op: "ack", seq }));
    this.acked.add(seq);
  }

  /** Receipts written but never acked — republish these verbatim on restart. */
  unacked(): WalRecord[] {
    return this.records.filter((r) => !this.acked.has(r.seq));
  }

  all(): readonly WalRecord[] {
    return this.records;
  }

  close(): void {
    closeSync(this.fd);
  }

  private writeLine(line: string): void {
    writeSync(this.fd, line + "\n");
    fsyncSync(this.fd); // durability before network visibility — the ordering rule
  }
}
