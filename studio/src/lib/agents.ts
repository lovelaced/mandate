/**
 * Agent data source. Until the MandateHub indexer + statement-store
 * subscription land, the studio serves the committed golden-vector agent so
 * every rendering and verification path is real — the receipts, signatures,
 * and hash chain are genuine sr25519 protocol objects, labeled as fixtures.
 */
import chainVector from "../../../spec/vectors/chain.json";
import manifestVector from "../../../spec/vectors/manifest.json";
import type { Manifest, Receipt } from "@mandate/core";
import { log } from "./telemetry";
import { hubAddress, listMandates } from "./hub";

export interface AgentRecord {
  key: string; // 0x pubkey
  name: string;
  manifest: Manifest;
  receipts: Receipt[];
  fixture: boolean;
}

export async function listAgents(): Promise<AgentRecord[]> {
  if (hubAddress()) {
    // Live path: mandates from Asset Hub via ReviveApi dry-runs; receipt
    // bodies join in when the Bulletin batch reader lands. Fixture appended
    // so the glass box always has a verifiable stream to show.
    const mandates = await listMandates();
    log({
      kind: "chain-read",
      summary: `MandateHub at ${hubAddress()}: ${mandates?.length ?? 0} mandate(s) on-chain (receipt streams pending statement/Bulletin wiring)`,
      raw: mandates?.map((m) => ({ id: String(m.id), sessionKey: m.sessionKey, live: m.live })),
    });
  }
  log({
    kind: "chain-read",
    summary: "agent index: golden-vector fixture (every object is real signed protocol data)",
    reproduce: "node watcher-cli/dist/index.js vectors",
  });
  const manifest = (manifestVector as { manifest: Manifest }).manifest;
  return [
    {
      key: (chainVector as { agent: string }).agent,
      name: manifest.agentName,
      manifest,
      receipts: (chainVector as { receipts: Receipt[] }).receipts,
      fixture: true,
    },
  ];
}

export async function getAgent(key: string): Promise<AgentRecord | null> {
  const agents = await listAgents();
  return agents.find((a) => a.key === key) ?? null;
}
