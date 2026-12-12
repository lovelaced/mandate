/**
 * MandateHub reads for the public pages — substrate-native only. Reads are
 * ReviveApi.call dry-runs (polkadot-api 3, unsafe API, no descriptors);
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

type Read = (fn: "nextMandateId" | "sessionKeyOf" | "isLive", args: unknown[]) => Promise<unknown>;

let hubPromise: Promise<Read | null> | null = null;

/** Lazy: the chain connection loads only when a hub address is configured,
 *  keeping the public pages light. Inside the Polkadot app the connection goes
 *  through the app (the page never dials a node itself); in a browser it opens
 *  its own WebSocket. Reads are ReviveApi dry-runs either way, never ETH RPC. */
function getHub(): Promise<Read | null> {
  if (!hubPromise) {
    hubPromise = (async () => {
      const addr = hubAddress();
      if (!addr) return null;
      const [{ createClient }, { getWsProvider }, { getHostProvider }, viem] = await Promise.all([
        import("polkadot-api"),
        import("polkadot-api/ws"),
        import("@parity/product-sdk-host"),
        import("viem"),
      ]);
      const provider = isInHost()
        ? await getHostProvider("0x4349b00e54897e21196fd331015fc5be0f14e118beb0375ed2bb1793737bb57a")
        : getWsProvider((import.meta.env.VITE_MANDATE_WS as string | undefined) ?? "wss://paseo-asset-hub-next-rpc.polkadot.io");
      if (!provider) return null;
      const api = createClient(provider).getUnsafeApi() as any;
      log({
        kind: "chain-read",
        summary: isInHost()
          ? "connected to Paseo Asset Hub Next through the Polkadot app (contract reads are ReviveApi dry-runs)"
          : "connected to Paseo Asset Hub Next directly (contract reads are ReviveApi dry-runs, no ETH RPC)",
        raw: { hub: addr },
      });
      // any account works as the origin of a read-only dry-run
      const origin = "5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM";
      return async (fn, args) => {
        const data = viem.encodeFunctionData({ abi: MANDATE_HUB_ABI, functionName: fn, args: args as never });
        const dry = await api.apis.ReviveApi.call(origin, addr.toLowerCase(), 0n, undefined, undefined, viem.hexToBytes(data));
        if (!dry.result.success || dry.result.value.flags & 1) throw new Error(`${fn} reverted`);
        const out = dry.result.value.data;
        return viem.decodeFunctionResult({ abi: MANDATE_HUB_ABI, functionName: fn, data: (typeof out === "string" ? out : viem.bytesToHex(out)) as `0x${string}` });
      };
    })();
  }
  return hubPromise;
}

/** Enumerate mandates from chain state (event indexer comes later). */
export async function listMandates(): Promise<HubMandate[] | null> {
  const read = await getHub();
  if (!read) return null;
  const next = (await read("nextMandateId", [])) as bigint;
  log({
    kind: "chain-read",
    summary: `MandateHub.nextMandateId() dry-run → ${next}`,
    reproduce: `# free read, no signer: ReviveApi.call(<any account>, ${hubAddress()}, 0, …, nextMandateId())`,
  });
  const out: HubMandate[] = [];
  for (let id = 1n; id < next; id++) {
    const [sk, live] = await Promise.all([read("sessionKeyOf", [id]), read("isLive", [id])]);
    out.push({ id, sessionKey: String(sk), live: live === true });
  }
  return out;
}
