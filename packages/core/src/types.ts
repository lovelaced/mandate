import type { Hex32 } from "./hash.js";

export type HexSig = `0x${string}`; // 64-byte sr25519 signature
export type HexPubkey = `0x${string}`; // 32-byte public key
export type H160 = `0x${string}`;

export type ActionKind =
  | "transfer"
  | "contract-call"
  | "xcm"
  | "statement"
  | "bulletin-put"
  | "inference"
  | "heartbeat"
  | "task-claim"
  | "task-submit";

export type ChainName =
  | "paseo-asset-hub"
  | "paseo"
  | "bulletin"
  | "statement-store"
  | "local";

export type ModelMode = "open-pinned" | "closed-api";
export type AuthMode = "alias" | "key";
export type ApprovalBand = "auto" | "approved" | "n/a";

export interface Receipt {
  v: "mandate/receipt/1";
  agent: HexPubkey;
  mandate: { hub: H160; id: string };
  seq: string;
  prev: Hex32;
  ts: string;
  action: {
    kind: ActionKind;
    chain: ChainName;
    target: H160 | HexPubkey | null;
    valuePlanck: string | null;
    callHash: Hex32 | null;
    txHash: Hex32 | null;
  };
  model: {
    provider: string;
    id: string;
    weightsHash: Hex32 | null;
    mode: ModelMode;
  };
  io: {
    inputCommit: Hex32;
    outputCommit: Hex32;
    outputPublic: string | null;
  };
  approval: {
    band: ApprovalBand;
    intentHash: Hex32 | null;
    ownerSig: string | null;
    nonce: string | null;
    approvedAt: string | null;
  };
  policyHash: Hex32;
  evidenceCid: string | null;
  auth: {
    mode: AuthMode;
    proof: string | null;
    ringLocation: string | null;
  };
  sig: HexSig;
}

export interface Checkpoint {
  v: "mandate/checkpoint/1";
  agent: HexPubkey;
  mandate: { hub: H160; id: string };
  fromSeq: string;
  toSeq: string;
  root: Hex32;
  prevRoot: Hex32;
  ts: string;
  sig: HexSig;
}

export interface Manifest {
  v: "mandate/manifest/1";
  agentName: string;
  owner: HexPubkey;
  authMode: AuthMode;
  alias: HexPubkey | null;
  ringContext: string | null;
  model: {
    provider: "local" | "anthropic" | "openai-compatible" | "custom";
    id: string;
    mode: ModelMode;
    weightsHash: Hex32 | null;
    runtime: string;
    params: Record<string, string>;
  };
  systemPrompt: string;
  policy: {
    description: string;
    intents: string[];
    hardLimits: string;
    approvalPolicy: string;
    inferenceBudget: { unit: "usd" | "tokens"; perEpoch: string; enforcement: string };
  };
  tools: { name: string; version: string }[];
  created: string;
  sig: HexSig;
}
