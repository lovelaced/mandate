/**
 * Statement-plane transport (spec §1a): announcements over the statement
 * store. The daemon runs OUTSIDE any host container, so it uses the
 * low-level `@novasamatech/statement-store` adapter directly — NOT
 * `StatementStoreClient`, whose only shipped transport is the host one
 * (`createTransport()` throws "Host statement store unavailable" outside a
 * container, verified against product-sdk-statement-store 0.5.0). This is
 * the same path proven by daemon/src/live/roundtrip.ts against live Paseo.
 *
 * Topics are 32-byte blake2b-256 tags: t1 = appName/protocol, t2 = agent
 * public key. A watcher subscribes on t2 to follow one agent.
 */
import { createLazyClient, createPapiStatementStoreAdapter, type StatementProver } from "@novasamatech/statement-store";
import { getWsProvider } from "@polkadot-api/ws-provider";
import { SS_PASEO_STABLE_STAGE_ENDPOINTS } from "@parity/product-sdk-terminal";
import { blake2b } from "@noble/hashes/blake2.js";
import { canonicalBytes, type ReceiptAnn } from "@mandate/core";
import type { AnnouncementPublisher } from "../attestor/attestor.js";

export const APP_NAME = "mandate";
const enc = (s: string) => new TextEncoder().encode(s);
const toHex = (b: Uint8Array): `0x${string}` =>
  ("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")) as `0x${string}`;

/** Deterministic topic set (32-byte hex tags) for an agent's announcements. */
export function announcementTopics(agentPubkey: Uint8Array): `0x${string}`[] {
  const proto = blake2b(enc(`${APP_NAME}/receipt-ann/1`), { dkLen: 32 });
  const agent = blake2b(agentPubkey, { dkLen: 32 });
  return [toHex(proto), toHex(agent)];
}

export interface StatementAnnouncer extends AnnouncementPublisher {
  destroy(): void;
}

function connect(endpoints: readonly string[] = SS_PASEO_STABLE_STAGE_ENDPOINTS) {
  const lazy = createLazyClient(getWsProvider([...endpoints]));
  const store = createPapiStatementStoreAdapter(lazy);
  return { lazy, store };
}

/**
 * @param prover  the statement prover bound to the session's allowance slot.
 *   In production this comes from the terminal adapter after QR pairing:
 *   `getStatementStoreProver(adapter, APP_NAME)` — submitting statements
 *   requires an authorized allowance, not just a keypair. Injecting it keeps
 *   this transport honest about that dependency (pairing is the pending
 *   milestone) and testable with a mock prover.
 */
export function createStatementAnnouncer(
  prover: StatementProver,
  agentPubkey: Uint8Array,
  endpoints?: readonly string[]
): StatementAnnouncer {
  const { store, lazy } = connect(endpoints);
  const topics = announcementTopics(agentPubkey);
  return {
    async announce(ann: ReceiptAnn): Promise<void> {
      const statement = { topics, data: canonicalBytes(ann) };
      const signed = await prover.generateMessageProof(statement).match(
        (s) => s,
        (e) => {
          throw new Error(`sign announcement seq ${ann.seq}: ${e.message}`);
        }
      );
      await store.submitStatement(signed).match(
        () => undefined,
        (e) => {
          throw new Error(`statement store rejected seq ${ann.seq}: ${(e as Error).constructor.name}`);
        }
      );
    },
    destroy: () => (lazy as { destroy?: () => void }).destroy?.(),
  };
}

/** Watcher side: subscribe to one agent's announcements by public key. */
export function subscribeAnnouncements(
  agentPubkey: Uint8Array,
  onAnn: (ann: ReceiptAnn) => void,
  endpoints?: readonly string[]
): () => void {
  const { store, lazy } = connect(endpoints);
  const agentTopicBytes = blake2b(agentPubkey, { dkLen: 32 });
  const unsub = store.subscribeStatements({ matchAny: [agentTopicBytes] }, (page) => {
    for (const s of page.statements) {
      if (!s.data) continue;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(s.data));
        if (parsed?.v === "mandate/receipt-ann/1") onAnn(parsed as ReceiptAnn);
      } catch {
        /* another app's statement on shared infra — ignore */
      }
    }
  });
  return () => {
    unsub();
    (lazy as { destroy?: () => void }).destroy?.();
  };
}
