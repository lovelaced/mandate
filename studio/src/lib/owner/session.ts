/**
 * The owner's side of Mandate, as it runs inside the Polkadot app (a mini app)
 * or, in development builds only, in a browser with a test key.
 *
 * Inside the app, the page has its own account for Mandate (the "phone
 * account"). The contract lets a linked phone account approve or decline the
 * agent's requests, pause, and revoke. Every action here is one contract call
 * sent from that account; the app sponsors the fee (its smart contract
 * allowance), so the account needs no PAS.
 *
 * Amounts: the contract counts in planck × Revive.NativeToEthRatio; this module
 * converts to planck on the way out, like the daemon's client.
 */
import { createClient, type PolkadotClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getHostProvider, isInsideContainerSync, getHostLocalStorage, getAccountsProvider } from "@parity/product-sdk-host";
import { SignerManager, type SignerAccount } from "@parity/product-sdk-signer";
import { encodeFunctionData, decodeFunctionResult, hexToBytes, bytesToHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { OWNER_ABI } from "./abi";

/** The mini app's dotNS name. It fixes the phone's account, so it never changes casually. */
export const PRODUCT_ID: string = (import.meta.env.VITE_MANDATE_PRODUCT as string | undefined) ?? "mandateapp.paseo";
/** Paseo Asset Hub Next (parachain 1500), where MandateHub lives. */
export const ASSET_HUB_NEXT_GENESIS = "0x4349b00e54897e21196fd331015fc5be0f14e118beb0375ed2bb1793737bb57a" as const;
const EMPTY_DATA_HASH = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470";

export type RequestState = "none" | "open" | "approved" | "declined" | "paid" | "cancelled" | "expired";
const STATES: RequestState[] = ["none", "open", "approved", "declined", "paid", "cancelled", "expired"];

export interface Request {
  number: bigint;
  target: Hex;
  /** planck */
  value: bigint;
  plainPayment: boolean;
  /** unix seconds */
  deadline: bigint;
  payBy: bigint;
  state: RequestState;
}

export interface MandateView {
  hub: Hex;
  id: bigint;
  live: boolean;
  revoked: boolean;
  paused: boolean;
  /** unix seconds */
  expiry: bigint;
  linked: boolean;
  request: Request;
}

export interface LinkedMandate {
  hub: Hex;
  id: string;
}

/** Where this page runs: inside the Polkadot app, or a plain browser. */
export function inApp(): boolean {
  try {
    return isInsideContainerSync();
  } catch {
    return false;
  }
}

/** Development builds may use a test key against a local chain; production never does. */
export const devKeyAllowed = import.meta.env.DEV;

export interface OwnerSession {
  account: SignerAccount;
  source: "app" | "test key";
  chain: { client: PolkadotClient; api: any; devSeal: boolean };
  read(hub: Hex, fn: string, args: unknown[]): Promise<unknown>;
  send(hub: Hex, fn: string, args: unknown[]): Promise<void>;
  view(hub: Hex, id: bigint): Promise<MandateView>;
  acceptInvite(hub: Hex, id: bigint, inviteSecret: Hex): Promise<void>;
  /** a payee contract's name() (a shop, a service), or null for a plain account */
  nameOf(address: Hex): Promise<string | null>;
}

let sessionPromise: Promise<OwnerSession> | null = null;

/** Connect once per page load. Inside the app this asks the wallet for the
 *  Mandate account and for the smart contract allowance that pays its fees. */
export function ownerSession(): Promise<OwnerSession> {
  return (sessionPromise ??= connect().catch((e) => {
    sessionPromise = null;
    throw e;
  }));
}

async function connect(): Promise<OwnerSession> {
  const host = inApp();
  if (!host && !devKeyAllowed) throw new Error("Open Mandate in the Polkadot app to approve requests from your phone.");

  const manager = new SignerManager({ dappName: PRODUCT_ID, persistence: null });
  const res = await manager.connect(host ? "host" : "dev");
  if (!res.ok) throw new Error(`The Polkadot app didn't connect: ${String((res.error as Error)?.message ?? res.error)}`);
  let account = manager.getState().selectedAccount;
  if (!host) {
    // //Charlie stands in for the phone on the local chain (funded there; see testing/chopsticks)
    const charlie = res.value.find((a) => a.name?.toLowerCase() === "charlie") ?? res.value[2];
    if (charlie) account = manager.selectAccount(charlie.address).ok ? charlie : account;
  }
  if (!account) throw new Error("The Polkadot app didn't share an account for Mandate. Close Mandate and open it again.");

  let client: PolkadotClient;
  let devSeal = false;
  if (host) {
    const provider = await getHostProvider(ASSET_HUB_NEXT_GENESIS);
    if (!provider) throw new Error("The Polkadot app couldn't connect to Paseo Asset Hub Next, where Mandate's contract lives.");
    client = createClient(provider);
  } else {
    const url = (import.meta.env.VITE_MANDATE_WS as string | undefined) ?? "ws://localhost:8000";
    client = createClient(getWsProvider(url));
    devSeal = /localhost|127\.0\.0\.1/.test(url);
  }
  const api = client.getUnsafeApi() as any;
  const chain = { client, api, devSeal };

  let ratio: bigint | null = null;
  const toPlanck = async (units: bigint) => {
    ratio ??= BigInt(await api.constants.Revive.NativeToEthRatio());
    return units / ratio;
  };

  async function dryRun(hub: Hex, data: Hex) {
    const dry = await api.apis.ReviveApi.call(account!.address, hub.toLowerCase(), 0n, undefined, undefined, hexToBytes(data));
    return dry;
  }

  async function read(hub: Hex, fn: string, args: unknown[]) {
    const data = encodeFunctionData({ abi: OWNER_ABI, functionName: fn as never, args: args as never });
    const dry = await dryRun(hub, data);
    if (!dry.result.success) throw new Error(`${fn}: the chain could not run it`);
    if (dry.result.value.flags & 1) throw new Error(`${fn}: the contract refused`);
    const out = dry.result.value.data;
    return decodeFunctionResult({ abi: OWNER_ABI, functionName: fn as never, data: (typeof out === "string" ? out : bytesToHex(out)) as Hex });
  }

  // Inside the app, sign on transaction format 1: format 0 carries no
  // signature on Asset Hub Next, so the chain can't tell who pays the fee
  // (it rejects it as Invalid/Payment). Format 1 is also the one that pays
  // from the account's PGAS allowance.
  let signer = account.getSigner();
  if (host) {
    const accounts = await getAccountsProvider();
    if (accounts) signer = accounts.getProductAccountSigner({ dotNsIdentifier: PRODUCT_ID, derivationIndex: 0, publicKey: account.publicKey }, { txExtVersion: 1 });
  }

  async function submit(tx: any) {
    const bytes: Uint8Array = await tx.create(signer);
    if (devSeal) {
      await (client as any)._request("author_submitExtrinsic", [bytesToHex(bytes)]);
      await (client as any)._request("dev_newBlock", [{ count: 1 }]);
      const events = (await api.query.System.Events.getValue()) as any[];
      if (events.some((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed")) throw new Error("the chain rejected the transaction");
      return;
    }
    const res = await client.submit(bytes);
    if (!res.ok) throw new Error(`the chain rejected the transaction (${JSON.stringify(res.dispatchError).slice(0, 120)})`);
  }

  // Fees inside the app come from the account's PGAS, a free allowance the app
  // tops up. Ask for it only when the balance is low, right before a
  // transaction, so opening Mandate never prompts. (2000000000 is PGAS's asset
  // id on Asset Hub Next; a claim gives 5·10^10, the app tops up below 20%.)
  const PGAS = 2_000_000_000;
  async function ensureFees() {
    if (!host) return;
    let units = 0n;
    try {
      units = BigInt((await api.query.Assets.Account.getValue(PGAS, account!.address))?.balance ?? 0n);
    } catch {
      return; // can't tell; let the transaction say
    }
    if (units >= 10_000_000_000n) return;
    const { requestResourceAllocation } = await import("@parity/product-sdk-host");
    await requestResourceAllocation([{ tag: "SmartContractAllowance", value: { tag: "Index", value: 0 } }]);
  }

  let mapped = false;
  async function ensureMapped() {
    if (mapped) return;
    const original = await api.query.Revive.OriginalAccount.getValue(account!.h160Address.toLowerCase());
    if (!original) await submit(api.tx.Revive.map_account());
    mapped = true;
  }

  async function send(hub: Hex, fn: string, args: unknown[]) {
    await ensureFees();
    await ensureMapped();
    const data = encodeFunctionData({ abi: OWNER_ABI, functionName: fn as never, args: args as never });
    const dry = await dryRun(hub, data);
    if (!dry.result.success || dry.result.value.flags & 1) throw new Error(`the contract refused ${fn}`);
    const w = dry.weight_required ?? dry.gas_required;
    const deposit = dry.storage_deposit?.type === "Charge" ? BigInt(dry.storage_deposit.value) * 2n : 10_000_000_000n;
    await submit(
      api.tx.Revive.call({
        dest: hub.toLowerCase(),
        value: 0n,
        weight_limit: w ? { ref_time: BigInt(w.ref_time) * 2n, proof_size: BigInt(w.proof_size) * 2n } : { ref_time: 50_000_000_000n, proof_size: 2_000_000n },
        storage_deposit_limit: deposit,
        data: hexToBytes(data),
      })
    );
  }

  async function view(hub: Hex, id: bigint): Promise<MandateView> {
    const [live, revoked, linked, r, m] = await Promise.all([
      read(hub, "isLive", [id]) as Promise<boolean>,
      read(hub, "isRevoked", [id]) as Promise<boolean>,
      read(hub, "isPhone", [id, account!.h160Address]) as Promise<boolean>,
      read(hub, "approvalRequestOf", [id]) as Promise<[bigint, Hex, bigint, Hex, bigint, number, Hex, bigint]>,
      read(hub, "mandates", [id]) as Promise<readonly unknown[]>,
    ]);
    const paused = m[15] === true;
    const expiry = m[5] as bigint;
    const [number, target, value, dataHash, deadline, state, , payBy] = r;
    return {
      hub, id, live, revoked, paused, expiry, linked,
      request: { number, target, value: await toPlanck(value), plainPayment: dataHash === EMPTY_DATA_HASH, deadline, payBy, state: STATES[state] ?? "none" },
    };
  }

  async function acceptInvite(hub: Hex, id: bigint, inviteSecret: Hex) {
    const digest = (await read(hub, "phoneInviteDigest", [id, account!.h160Address])) as Hex;
    const sig = await privateKeyToAccount(inviteSecret).signMessage({ message: { raw: digest } });
    await send(hub, "acceptPhone", [id, sig]);
  }

  const names = new Map<string, string | null>();
  async function nameOf(address: Hex): Promise<string | null> {
    const key = address.toLowerCase();
    if (names.has(key)) return names.get(key)!;
    let name: string | null = null;
    try {
      const dry = await dryRun(address, "0x06fdde03"); // name()
      if (dry.result.success && !(dry.result.value.flags & 1)) {
        const out = dry.result.value.data;
        const decoded = decodeFunctionResult({
          abi: [{ type: "function", name: "name", inputs: [], outputs: [{ type: "string" }], stateMutability: "view" }],
          functionName: "name",
          data: (typeof out === "string" ? out : bytesToHex(out)) as Hex,
        }) as string;
        name = decoded.trim().slice(0, 40) || null;
      }
    } catch {
      name = null; // a plain account, or a contract without a name
    }
    names.set(key, name);
    return name;
  }

  return { account, source: host ? "app" : "test key", chain, read, send, view, acceptInvite, nameOf };
}

// ------------------------------------------------------------------ storage
// Which mandates this phone is linked to. The contract has no list of them,
// so the page remembers what it linked (in the app's storage for Mandate).

const KEY = "mandate:linked";

export async function loadLinked(): Promise<LinkedMandate[]> {
  if (inApp()) {
    const s = await getHostLocalStorage();
    return ((await s?.readJSON(KEY)) as LinkedMandate[] | null) ?? [];
  }
  return JSON.parse(localStorage.getItem(KEY) ?? "[]") as LinkedMandate[];
}

export async function rememberLinked(m: LinkedMandate): Promise<void> {
  const all = (await loadLinked()).filter((x) => !(x.hub.toLowerCase() === m.hub.toLowerCase() && x.id === m.id));
  all.unshift(m);
  if (inApp()) await (await getHostLocalStorage())?.writeJSON(KEY, all);
  else localStorage.setItem(KEY, JSON.stringify(all));
}

export async function forgetLinked(m: LinkedMandate): Promise<void> {
  const all = (await loadLinked()).filter((x) => !(x.hub.toLowerCase() === m.hub.toLowerCase() && x.id === m.id));
  if (inApp()) await (await getHostLocalStorage())?.writeJSON(KEY, all);
  else localStorage.setItem(KEY, JSON.stringify(all));
}
