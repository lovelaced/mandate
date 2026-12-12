/**
 * MandateHub client for the daemon — substrate-native (polkadot-api over
 * WebSocket), no ETH RPC. Reads are free ReviveApi dry-runs; writes are
 * Revive.call extrinsics signed by the session key. The exact call shapes
 * were proven by the chopsticks e2e on the real Asset Hub Next runtime.
 *
 * Units. Everything this client takes and returns is in planck, the chain's
 * smallest native unit. A contract on pallet-revive counts money in a finer
 * unit: one planck is `Revive.NativeToEthRatio` of them (10^8 on Asset Hub,
 * where the token has 10 decimals and contracts see 18). So every amount that
 * travels as a contract ARGUMENT (a payment value, a cap) is multiplied by
 * that ratio here, on the way in. The `value` attached to a call (funding a
 * mandate) is native planck already; the pallet scales it, so it is passed
 * through untouched. Skip the conversion and a payment moves 10^8 times less
 * than it says while the funded budget stops bounding anything.
 */
import { createClient, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import type { KeyringPair } from "@polkadot/keyring/types";
import { encodeFunctionData, decodeFunctionResult, type Abi, type Hex } from "viem";

const GAS = { ref_time: 500_000_000_000n, proof_size: 5_000_000n };
const DEPOSIT = 100_000_000_000_000n;

/** The chain could not be reached. Distinct from a chain-level revert/false so
 *  callers retry instead of treating it as a result (e.g. "mandate dead"). */
export class TransportError extends Error {
  readonly transient = true;
  constructor(msg: string) {
    super(msg);
    this.name = "TransportError";
  }
}

export const HUB_ABI = [
  { type: "function", name: "sessionKeyOf", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "address" }], stateMutability: "view" },
  { type: "function", name: "isLive", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  { type: "function", name: "nextMandateId", inputs: [], outputs: [{ type: "uint64" }], stateMutability: "view" },
  {
    type: "function",
    name: "createMandate",
    inputs: [
      { name: "guardian", type: "address" }, { name: "sessionKey", type: "address" },
      { name: "manifestHash", type: "bytes32" }, { name: "manifestCid", type: "string" },
      { name: "expiry", type: "uint64" }, { name: "heartbeatEvery", type: "uint64" },
      { name: "epochLen", type: "uint64" }, { name: "capPerEpoch", type: "uint128" },
      { name: "autoCapPerAction", type: "uint128" }, { name: "approvalCapPerAction", type: "uint128" },
      { name: "approveUnknownTargets", type: "bool" },
    ],
    outputs: [{ type: "uint64" }],
    stateMutability: "payable",
  },
  {
    type: "function",
    name: "canExecute",
    inputs: [{ name: "id", type: "uint64" }, { name: "target", type: "address" }, { name: "value", type: "uint128" }],
    outputs: [{ name: "band", type: "uint8" }, { name: "reason", type: "string" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "execute",
    inputs: [{ name: "id", type: "uint64" }, { name: "target", type: "address" }, { name: "value", type: "uint128" }, { name: "data", type: "bytes" }],
    outputs: [{ type: "bytes" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "setCaps",
    inputs: [
      { name: "id", type: "uint64" }, { name: "capPerEpoch", type: "uint128" },
      { name: "autoCapPerAction", type: "uint128" }, { name: "approvalCapPerAction", type: "uint128" },
      { name: "approveUnknownTargets", type: "bool" }, { name: "epochLen", type: "uint64" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  { type: "function", name: "setAllowlist", inputs: [{ name: "id", type: "uint64" }, { name: "target", type: "address" }, { name: "ok", type: "bool" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "setExpiry", inputs: [{ name: "id", type: "uint64" }, { name: "expiry", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "setHeartbeatEvery", inputs: [{ name: "id", type: "uint64" }, { name: "heartbeatEvery", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "pause", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "unpause", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "revoke", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "heartbeat", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  // ---- approval requests (answered from the owner's phone or the owner key)
  {
    type: "function",
    name: "requestApproval",
    inputs: [{ name: "id", type: "uint64" }, { name: "target", type: "address" }, { name: "value", type: "uint128" }, { name: "data", type: "bytes" }, { name: "window", type: "uint64" }],
    outputs: [{ name: "number", type: "uint64" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "approvalRequestOf",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      { name: "number", type: "uint64" }, { name: "target", type: "address" }, { name: "value", type: "uint128" },
      { name: "dataHash", type: "bytes32" }, { name: "deadline", type: "uint64" }, { name: "state", type: "uint8" }, { name: "hash", type: "bytes32" },
      { name: "payBy", type: "uint64" },
    ],
    stateMutability: "view",
  },
  { type: "function", name: "approveRequest", inputs: [{ name: "id", type: "uint64" }, { name: "number", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "declineRequest", inputs: [{ name: "id", type: "uint64" }, { name: "number", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "withdrawRequest", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "executeApproved", inputs: [{ name: "id", type: "uint64" }, { name: "data", type: "bytes" }], outputs: [{ type: "bytes" }], stateMutability: "nonpayable" },
  // ---- linked phones
  { type: "function", name: "invitePhone", inputs: [{ name: "id", type: "uint64" }, { name: "inviteKey", type: "address" }, { name: "deadline", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "acceptPhone", inputs: [{ name: "id", type: "uint64" }, { name: "sig", type: "bytes" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "phoneInviteDigest", inputs: [{ name: "id", type: "uint64" }, { name: "phone", type: "address" }], outputs: [{ type: "bytes32" }], stateMutability: "view" },
  { type: "function", name: "linkPhone", inputs: [{ name: "id", type: "uint64" }, { name: "phone", type: "address" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "unlinkPhone", inputs: [{ name: "id", type: "uint64" }, { name: "phone", type: "address" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "isPhone", inputs: [{ name: "id", type: "uint64" }, { name: "phone", type: "address" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  { type: "function", name: "phoneCount", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "uint8" }], stateMutability: "view" },
  {
    type: "function",
    name: "mandates",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      { name: "owner", type: "address" }, { name: "guardian", type: "address" }, { name: "sessionKey", type: "address" },
      { name: "manifestHash", type: "bytes32" }, { name: "manifestCid", type: "string" }, { name: "expiry", type: "uint64" },
      { name: "heartbeatEvery", type: "uint64" }, { name: "lastHeartbeat", type: "uint64" }, { name: "epochLen", type: "uint64" },
      { name: "capPerEpoch", type: "uint128" }, { name: "autoCapPerAction", type: "uint128" }, { name: "approvalCapPerAction", type: "uint128" },
      { name: "approveUnknownTargets", type: "bool" }, { name: "spentThisEpoch", type: "uint128" }, { name: "epochStart", type: "uint64" },
      { name: "paused", type: "bool" }, { name: "revoked", type: "bool" }, { name: "operatorBond", type: "uint128" },
    ],
    stateMutability: "view",
  },
  { type: "function", name: "balanceOf", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
  {
    type: "function",
    name: "checkpoint",
    inputs: [{ name: "id", type: "uint64" }, { name: "root", type: "bytes32" }, { name: "fromSeq", type: "uint64" }, { name: "toSeq", type: "uint64" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const satisfies Abi;

export type Band = 0 | 1 | 2; // forbidden | approval | autonomous

/** Request states as the contract reports them (REQ_* in MandateHub.sol). */
export const REQUEST_STATE = ["none", "open", "approved", "declined", "paid", "cancelled", "expired"] as const;
export type RequestState = (typeof REQUEST_STATE)[number];

export interface ApprovalRequest {
  number: bigint;
  target: Hex;
  /** planck */
  value: bigint;
  dataHash: Hex;
  /** unix seconds */
  deadline: bigint;
  state: RequestState;
  /** binds hub, chain, mandate and the exact terms; what a receipt records as intentHash */
  hash: Hex;
  /** unix seconds; set on approval, the agent must pay before it (0 until approved) */
  payBy: bigint;
}

export interface CreateMandateArgs {
  guardian: Hex;
  sessionKey: Hex;
  manifestHash: Hex;
  manifestCid: string;
  expiry: bigint;
  heartbeatEvery: bigint;
  epochLen: bigint;
  capPerEpoch: bigint;
  autoCapPerAction: bigint;
  approvalCapPerAction: bigint;
  approveUnknownTargets: boolean;
  fund: bigint;
}

export interface Standing {
  owner: Hex;
  balance: bigint;
  autoCapPerAction: bigint;
  approvalCapPerAction: bigint;
  capPerEpoch: bigint;
  /** spent in the current period; 0 once the period has rolled over */
  spentThisEpoch: bigint;
  epochLen: bigint;
  epochEnds: bigint;
  expiry: bigint;
  heartbeatEvery: bigint;
  lastHeartbeat: bigint;
  paused: boolean;
  revoked: boolean;
}

export interface HubClient {
  canExecute(id: bigint, target: Hex, value: bigint): Promise<{ band: Band; reason: string }>;
  isLive(id: bigint): Promise<boolean>;
  nextMandateId(): Promise<bigint>;
  /** Owner op. Returns the newly-created mandate id (pre-increment nextMandateId). */
  createMandate(a: CreateMandateArgs): Promise<{ id: bigint; txHash: Hex }>;
  execute(id: bigint, target: Hex, value: bigint, data?: Hex): Promise<{ txHash: Hex }>;
  checkpoint(id: bigint, root: Hex, fromSeq: bigint, toSeq: bigint): Promise<void>;
  /** owner operations — sign with the OWNER pair, not the session key */
  setCaps(id: bigint, capPerEpoch: bigint, auto: bigint, ask: bigint, approveUnknown: boolean, epochLen: bigint): Promise<{ txHash: Hex }>;
  setAllowlist(id: bigint, target: Hex, ok: boolean): Promise<{ txHash: Hex }>;
  setExpiry(id: bigint, expiry: bigint): Promise<{ txHash: Hex }>;
  setHeartbeatEvery(id: bigint, heartbeatEvery: bigint): Promise<{ txHash: Hex }>;
  pause(id: bigint): Promise<{ txHash: Hex }>;
  unpause(id: bigint): Promise<{ txHash: Hex }>;
  revoke(id: bigint): Promise<{ txHash: Hex }>;
  heartbeat(id: bigint): Promise<{ txHash: Hex }>;
  /** session key: open a request for one payment in the approval band; returns its number */
  requestApproval(id: bigint, target: Hex, value: bigint, data: Hex, windowSecs: bigint): Promise<{ number: bigint; txHash: Hex }>;
  approvalRequestOf(id: bigint): Promise<ApprovalRequest>;
  /** phone or owner */
  approveRequest(id: bigint, number: bigint): Promise<{ txHash: Hex }>;
  declineRequest(id: bigint, number: bigint): Promise<{ txHash: Hex }>;
  /** session key: withdraw its own open or approved request */
  withdrawRequest(id: bigint): Promise<{ txHash: Hex }>;
  /** session key: pay the approved request */
  executeApproved(id: bigint, data?: Hex): Promise<{ txHash: Hex }>;
  /** owner */
  invitePhone(id: bigint, inviteKey: Hex, deadline: bigint): Promise<{ txHash: Hex }>;
  linkPhone(id: bigint, phone: Hex): Promise<{ txHash: Hex }>;
  unlinkPhone(id: bigint, phone: Hex): Promise<{ txHash: Hex }>;
  /** phone: accept an invite with the invite key's signature over phoneInviteDigest */
  acceptPhone(id: bigint, sig: Hex): Promise<{ txHash: Hex }>;
  phoneInviteDigest(id: bigint, phone: Hex): Promise<Hex>;
  isPhone(id: bigint, phone: Hex): Promise<boolean>;
  phoneCount(id: bigint): Promise<number>;
  /** where a mandate stands: its money and limits in planck, times in unix seconds */
  standing(id: bigint): Promise<Standing>;
  /** contract units (what a contract sees as msg.value) to planck */
  toPlanck(units: bigint): Promise<bigint>;
  /** the newest checkpoint anchored for a mandate, or null before the first */
  lastCheckpoint(id: bigint): Promise<{ root: Hex; fromSeq: bigint; toSeq: bigint } | null>;
  /** a read-only call to any contract (a shop's catalog, its name) */
  readContract<T = unknown>(address: Hex, abi: readonly unknown[], fn: string, args?: unknown[]): Promise<T>;
  /** the contract address (H160) of this client's signer */
  myAddress(): Promise<Hex>;
  destroy(): void;
}

export function createHubClient(ws: string, hub: Hex, sessionPair: KeyringPair, opts?: {
  /** chopsticks needs author_submit + dev_newBlock; live nodes use signAndSubmit */
  devSeal?: boolean;
}): HubClient {
  const client = createClient(getWsProvider(ws));
  const api = client.getUnsafeApi() as any;
  const dest = hub.toLowerCase() as Hex;
  const signer = getPolkadotSigner(sessionPair.publicKey, "Sr25519", (m) => sessionPair.sign(m));
  const origin = sessionPair.address;

  /** Contract units per planck, read once from the runtime. */
  let ratio: Promise<bigint> | null = null;
  const nativeToEthRatio = (): Promise<bigint> =>
    (ratio ??= (async () => {
      let raw: unknown;
      try {
        raw = await api.constants.Revive.NativeToEthRatio();
      } catch (e) {
        ratio = null; // let the next call try again
        if (/not found|incompatible|undefined/i.test(String(e))) {
          throw new Error(`this chain's runtime has no Revive.NativeToEthRatio constant: ${String(e).slice(0, 120)}`);
        }
        throw new TransportError(`NativeToEthRatio: chain unreachable — ${String(e).slice(0, 120)}`);
      }
      const n = BigInt(raw as number | bigint);
      if (n < 1n) throw new Error(`Revive.NativeToEthRatio is ${n}; expected a positive integer`);
      return n;
    })());
  /** planck → the unit MandateHub counts in */
  const toContract = async (planck: bigint): Promise<bigint> => planck * (await nativeToEthRatio());
  /** the unit MandateHub counts in → planck (exact for anything this client wrote) */
  const fromContract = async (units: bigint): Promise<bigint> => units / (await nativeToEthRatio());

  /** Raw dry-run: separates a TRANSPORT failure (RPC unreachable — the caller
   *  must retry, never treat as a result) from a chain-level outcome. */
  async function rawDryRun(fn: string, args: unknown[], value = 0n, from = origin) {
    const data = encodeFunctionData({ abi: HUB_ABI, functionName: fn as never, args: args as never });
    let dry: any;
    try {
      dry = await api.apis.ReviveApi.call(from, dest, value, undefined, undefined, Binary.fromHex(data));
    } catch (e) {
      throw new TransportError(`${fn}: chain unreachable — ${String(e).slice(0, 120)}`);
    }
    return { dry, data };
  }

  async function dryRun(fn: string, args: unknown[], value = 0n, from = origin) {
    const { dry } = await rawDryRun(fn, args, value, from);
    if (!dry.result.success) throw new Error(`${fn}: dispatch failure ${JSON.stringify(dry.result.value)}`);
    if (dry.result.value.flags & 1) throw new Error(`REVERTED:${fn}`);
    const hexOut = typeof dry.result.value.data === "string" ? dry.result.value.data : ("0x" + Buffer.from(dry.result.value.data).toString("hex"));
    return decodeFunctionResult({ abi: HUB_ABI, functionName: fn as never, data: hexOut as Hex });
  }

  async function submit(fn: string, args: unknown[], value = 0n): Promise<{ txHash: Hex }> {
    // pre-flight the real submission: surfaces reverts before paying AND sizes
    // gas/deposit from what the call actually needs (not a hard-coded guess).
    const { dry, data } = await rawDryRun(fn, args, value);
    if (!dry.result.success) throw new Error(`${fn}: dispatch failure ${JSON.stringify(dry.result.value)}`);
    if (dry.result.value.flags & 1) throw new Error(`REVERTED:${fn}`);
    const weight = dry.gas_required ?? dry.weight_required;
    const weight_limit = weight
      ? { ref_time: (weight.ref_time * 2n) as bigint, proof_size: (weight.proof_size * 2n) as bigint }
      : GAS;
    const storage_deposit_limit =
      dry.storage_deposit?.type === "Charge" && dry.storage_deposit.value != null
        ? (dry.storage_deposit.value * 2n) as bigint
        : DEPOSIT;
    const call = api.tx.Revive.call({
      dest,
      value,
      weight_limit,
      storage_deposit_limit,
      data: Binary.fromHex(data),
    });
    if (opts?.devSeal) {
      const signed = await call.sign(signer);
      const hex = "0x" + Buffer.from(signed).toString("hex");
      const txHash = (await (client as any)._request("author_submitExtrinsic", [hex])) as Hex;
      await (client as any)._request("dev_newBlock", [{ count: 1 }]);
      const events = (await api.query.System.Events.getValue()) as any[];
      const failed = events.find((e) => e.event.type === "System" && e.event.value.type === "ExtrinsicFailed");
      if (failed) throw new Error(`tx failed on-chain: ${fn}`);
      return { txHash };
    }
    const res = await call.signAndSubmit(signer);
    if (!res.ok) throw new Error(`tx failed: ${JSON.stringify(res.dispatchError)}`);
    return { txHash: res.txHash as Hex };
  }

  return {
    async canExecute(id, target, value) {
      const [band, reason] = (await dryRun("canExecute", [id, target, await toContract(value)])) as [number, string];
      return { band: band as Band, reason };
    },
    async nextMandateId() {
      return (await dryRun("nextMandateId", [])) as bigint;
    },
    async createMandate(a) {
      const id = (await dryRun("nextMandateId", [])) as bigint; // the id this call will take
      const { txHash } = await submit(
        "createMandate",
        [
          a.guardian, a.sessionKey, a.manifestHash, a.manifestCid, a.expiry, a.heartbeatEvery, a.epochLen,
          await toContract(a.capPerEpoch), await toContract(a.autoCapPerAction), await toContract(a.approvalCapPerAction),
          a.approveUnknownTargets,
        ],
        a.fund // call value: native planck, scaled by the pallet
      );
      return { id, txHash };
    },
    async isLive(id) {
      // Returns the decoded bool. A TransportError (RPC unreachable) propagates
      // so the caller retries — it must NEVER be read as "not live" / "killed"
      // (audit finding D1). A genuinely revoked/paused/expired mandate decodes
      // to false without throwing.
      return (await dryRun("isLive", [id])) as boolean;
    },
    async execute(id, target, value, data = "0x") {
      return submit("execute", [id, target, await toContract(value), data], 0n);
    },
    async checkpoint(id, root, fromSeq, toSeq) {
      await submit("checkpoint", [id, root, fromSeq, toSeq]);
    },
    setCaps: async (id, cap, auto, ask, unknown, epochLen) =>
      submit("setCaps", [id, await toContract(cap), await toContract(auto), await toContract(ask), unknown, epochLen]),
    setAllowlist: (id, target, ok) => submit("setAllowlist", [id, target, ok]),
    setExpiry: (id, expiry) => submit("setExpiry", [id, expiry]),
    setHeartbeatEvery: (id, hb) => submit("setHeartbeatEvery", [id, hb]),
    pause: (id) => submit("pause", [id]),
    unpause: (id) => submit("unpause", [id]),
    revoke: (id) => submit("revoke", [id]),
    heartbeat: (id) => submit("heartbeat", [id]),
    async requestApproval(id, target, value, data, windowSecs) {
      const args = [id, target, await toContract(value), data, windowSecs];
      const number = (await dryRun("requestApproval", args)) as bigint; // the number this call will take
      const { txHash } = await submit("requestApproval", args);
      return { number, txHash };
    },
    async approvalRequestOf(id) {
      const [number, target, value, dataHash, deadline, state, hash, payBy] = (await dryRun("approvalRequestOf", [id])) as [
        bigint, Hex, bigint, Hex, bigint, number, Hex, bigint,
      ];
      return {
        number,
        target: target.toLowerCase() as Hex,
        value: await fromContract(value),
        dataHash,
        deadline,
        state: REQUEST_STATE[state] ?? "none",
        hash,
        payBy,
      };
    },
    approveRequest: (id, number) => submit("approveRequest", [id, number]),
    declineRequest: (id, number) => submit("declineRequest", [id, number]),
    withdrawRequest: (id) => submit("withdrawRequest", [id]),
    executeApproved: (id, data = "0x") => submit("executeApproved", [id, data]),
    invitePhone: (id, inviteKey, deadline) => submit("invitePhone", [id, inviteKey, deadline]),
    linkPhone: (id, phone) => submit("linkPhone", [id, phone]),
    unlinkPhone: (id, phone) => submit("unlinkPhone", [id, phone]),
    acceptPhone: (id, sig) => submit("acceptPhone", [id, sig]),
    phoneInviteDigest: async (id, phone) => (await dryRun("phoneInviteDigest", [id, phone])) as Hex,
    isPhone: async (id, phone) => (await dryRun("isPhone", [id, phone])) as boolean,
    phoneCount: async (id) => Number(await dryRun("phoneCount", [id])),
    toPlanck: (units) => fromContract(units),
    async lastCheckpoint(id) {
      const CP_ABI = [
        { type: "function", name: "checkpointCount", inputs: [{ type: "uint64" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
        {
          type: "function",
          name: "checkpointAt",
          inputs: [{ type: "uint64" }, { type: "uint256" }],
          outputs: [{ type: "tuple", components: [{ name: "root", type: "bytes32" }, { name: "fromSeq", type: "uint64" }, { name: "toSeq", type: "uint64" }, { name: "blockNumber", type: "uint64" }] }],
          stateMutability: "view",
        },
      ] as const;
      const n = await this.readContract<bigint>(dest as Hex, CP_ABI, "checkpointCount", [id]);
      if (n === 0n) return null;
      const cp = await this.readContract<{ root: Hex; fromSeq: bigint; toSeq: bigint }>(dest as Hex, CP_ABI, "checkpointAt", [id, n - 1n]);
      return { root: cp.root, fromSeq: cp.fromSeq, toSeq: cp.toSeq };
    },
    async readContract(address, abi, fn, args = []) {
      const data = (encodeFunctionData as (p: unknown) => Hex)({ abi, functionName: fn, args });
      let dry: any;
      try {
        dry = await api.apis.ReviveApi.call(origin, address.toLowerCase(), 0n, undefined, undefined, Binary.fromHex(data));
      } catch (e) {
        throw new TransportError(`${fn}: chain unreachable — ${String(e).slice(0, 120)}`);
      }
      if (!dry.result.success) throw new Error(`${fn}: dispatch failure ${JSON.stringify(dry.result.value)}`);
      if (dry.result.value.flags & 1) throw new Error(`REVERTED:${fn}`);
      const out = typeof dry.result.value.data === "string" ? dry.result.value.data : "0x" + Buffer.from(dry.result.value.data).toString("hex");
      return (decodeFunctionResult as (p: unknown) => never)({ abi, functionName: fn, data: out as Hex });
    },
    async standing(id) {
      const m = (await dryRun("mandates", [id])) as readonly unknown[];
      const balance = (await dryRun("balanceOf", [id])) as bigint;
      const now = BigInt(Math.floor(Date.now() / 1000));
      const epochLen = m[8] as bigint;
      const epochStart = m[14] as bigint;
      const rolled = epochLen > 0n && now >= epochStart + epochLen;
      return {
        owner: (m[0] as string).toLowerCase() as Hex,
        balance: await fromContract(balance),
        autoCapPerAction: await fromContract(m[10] as bigint),
        approvalCapPerAction: await fromContract(m[11] as bigint),
        capPerEpoch: await fromContract(m[9] as bigint),
        spentThisEpoch: rolled ? 0n : await fromContract(m[13] as bigint),
        epochLen,
        epochEnds: rolled ? now + epochLen : epochStart + epochLen,
        expiry: m[5] as bigint,
        heartbeatEvery: m[6] as bigint,
        lastHeartbeat: m[7] as bigint,
        paused: m[15] as boolean,
        revoked: m[16] as boolean,
      };
    },
    async myAddress() {
      try {
        const a = await api.apis.ReviveApi.address(origin);
        return (typeof a === "string" ? a : (a.asHex?.() ?? Binary.toHex(a))).toLowerCase() as Hex;
      } catch (e) {
        throw new TransportError(`address: chain unreachable — ${String(e).slice(0, 120)}`);
      }
    },
    destroy: () => client.destroy(),
  };
}
