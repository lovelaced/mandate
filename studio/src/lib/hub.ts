/**
 * MandateHub client — substrate-native only. Reads are ReviveApi.call
 * dry-runs over WebSocket via @parity/product-sdk-contracts (.query());
 * writes will go through .tx() with SignerManager product accounts
 * (host_create_transaction — Paseo Next v2 ships the AsPgas signed
 * extension, so the PJS signing path is not usable). No ETH RPC anywhere.
 *
 * Configure with VITE_MANDATE_HUB=<H160> once the contracts are deployed
 * (resolc → Revive.instantiate_with_code, see ops/RUNBOOK.md §2); without
 * it the studio serves the golden-vector fixture.
 */
import { log } from "./telemetry";
import { isInHost } from "./host/detect";

// Minimal ABI surface for the public pages (viem entry format).
export const MANDATE_HUB_ABI = [
  { type: "function", name: "nextMandateId", inputs: [], outputs: [{ name: "", type: "uint64" }], stateMutability: "view" },
  { type: "function", name: "sessionKeyOf", inputs: [{ name: "id", type: "uint64" }], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "isLive", inputs: [{ name: "id", type: "uint64" }], outputs: [{ name: "", type: "bool" }], stateMutability: "view" },
  {
    type: "function",
    name: "canExecute",
    inputs: [
      { name: "id", type: "uint64" },
      { name: "target", type: "address" },
      { name: "value", type: "uint128" },
    ],
    outputs: [
      { name: "band", type: "uint8" },
      { name: "reason", type: "string" },
    ],
    stateMutability: "view",
  },
] as const;

export interface HubMandate {
  id: bigint;
  sessionKey: string;
  live: boolean;
}

export function hubAddress(): string | null {
  return (import.meta.env.VITE_MANDATE_HUB as string | undefined) ?? null;
}

type HubContract = {
  nextMandateId: { query: () => Promise<{ success: boolean; value: bigint }> };
  sessionKeyOf: { query: (id: bigint) => Promise<{ success: boolean; value: string }> };
  isLive: { query: (id: bigint) => Promise<{ success: boolean; value: boolean }> };
};

let hubPromise: Promise<HubContract | null> | null = null;

/** Lazy: the chain client (and its descriptors chunk) load only when a hub
 *  address is configured, keeping the public pages light.
 *
 *  dotli's contract: a sandboxed app gets chain access through the host
 *  bridge, NOT by dialing an RPC itself (the sandbox-checker flags a raw
 *  WebSocket, and the host may refuse it). So inside a container we defer to
 *  the host-provided provider; only standalone browsing opens its own
 *  connection. Reads are ReviveApi dry-runs either way — never ETH RPC. */
function getHub(): Promise<HubContract | null> {
  if (!hubPromise) {
    hubPromise = (async () => {
      const addr = hubAddress();
      if (!addr) return null;
      if (isInHost()) {
        // The host-routed provider path rides on the account/signing bridge,
        // which pairs with product-sdk-host once its protocol version is
        // confirmed against the live dotli host-container (see spec/VERSIONS).
        // Until then, don't open a raw socket the sandbox would flag.
        log({
          kind: "host",
          summary: "inside a host container — chain access will route through the host bridge (raw WebSocket suppressed); live Hub reads pending host-provider wiring",
          raw: { hub: addr },
        });
        return null;
      }
      const [{ createChainClient }, { createContractFromClient }, { paseo_asset_hub }] = await Promise.all([
        import("@parity/product-sdk-chain-client"),
        import("@parity/product-sdk-contracts"),
        import("@parity/product-sdk-descriptors/paseo-asset-hub"),
      ]);
      const client = await createChainClient({ chains: { assetHub: paseo_asset_hub } });
      log({
        kind: "chain-read",
        summary: "standalone: connected to Paseo Asset Hub Next directly (contract reads are ReviveApi dry-runs — no ETH RPC)",
        raw: { hub: addr },
      });
      return createContractFromClient(
        client.raw.assetHub,
        paseo_asset_hub,
        addr as `0x${string}`,
        MANDATE_HUB_ABI as unknown as Parameters<typeof createContractFromClient>[3]
      ) as unknown as HubContract;
    })();
  }
  return hubPromise;
}

/** Enumerate mandates from chain state (event indexer comes later). */
export async function listMandates(): Promise<HubMandate[] | null> {
  const hub = await getHub();
  if (!hub) return null;
  const next = await hub.nextMandateId.query();
  if (!next.success) return [];
  log({
    kind: "chain-read",
    summary: `MandateHub.nextMandateId() dry-run → ${next.value}`,
    reproduce: `# free read, no signer:\n# contract.nextMandateId.query() via @parity/product-sdk-contracts`,
  });
  const out: HubMandate[] = [];
  for (let id = 1n; id < next.value; id++) {
    const [sk, live] = await Promise.all([hub.sessionKeyOf.query(id), hub.isLive.query(id)]);
    if (sk.success) out.push({ id, sessionKey: sk.value, live: live.success && live.value });
  }
  return out;
}
