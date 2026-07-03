/**
 * Statement-plane transport (spec §1a): announcements over the statement
 * store in LOCAL mode — the daemon runs outside any container and signs
 * statements with its sr25519 session key via StatementSignerWithKey.
 *
 * Topic routing: topic1 is the appName hash (SDK-managed); topic2 carries
 * the agent public key hex so watchers subscribe per agent.
 */
import { StatementStoreClient } from "@parity/product-sdk-statement-store";
import type { KeyringPair } from "@polkadot/keyring/types";
import type { ReceiptAnn } from "@mandate/core";
import type { AnnouncementPublisher } from "../attestor/attestor.js";

export const APP_NAME = "mandate";

export interface StatementAnnouncer extends AnnouncementPublisher {
  destroy(): void;
}

export async function createStatementAnnouncer(pair: KeyringPair): Promise<StatementAnnouncer> {
  const client = new StatementStoreClient({ appName: APP_NAME });
  await client.connect({
    mode: "local",
    signer: {
      publicKey: pair.publicKey,
      sign: (msg: Uint8Array) => pair.sign(msg),
    },
  });
  const agentTopic = uint8ToHex(pair.publicKey);
  return {
    async announce(ann: ReceiptAnn): Promise<void> {
      const accepted = await client.publish<ReceiptAnn>(ann, { topic2: agentTopic });
      if (!accepted) throw new Error(`statement store rejected announcement seq ${ann.seq}`);
    },
    destroy: () => client.destroy(),
  };
}

/** Watcher side: subscribe to one agent's announcements. */
export async function subscribeAnnouncements(
  agentPubkeyHex: string,
  onAnn: (ann: ReceiptAnn) => void,
  pair: KeyringPair
): Promise<() => void> {
  const client = new StatementStoreClient({ appName: APP_NAME });
  await client.connect({
    mode: "local",
    signer: { publicKey: pair.publicKey, sign: (msg: Uint8Array) => pair.sign(msg) },
  });
  const sub = client.subscribe<ReceiptAnn>((statement) => onAnn(statement.data), {
    topic2: agentPubkeyHex,
  });
  return () => {
    sub.unsubscribe();
    client.destroy();
  };
}

function uint8ToHex(bytes: Uint8Array): string {
  let s = "0x";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}
