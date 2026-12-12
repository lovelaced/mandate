/**
 * Build + sign an agent manifest (the "constitution") for `mandated create`.
 * The manifest is public by design — it names the model provider and id and
 * nothing secret (keys enter via env only, never here). The owner key signs
 * it; its blake2b-256 hash is what the mandate binds on-chain.
 */
import { signBody, type Manifest } from "@mandate/core";
import type { KeyringPair } from "@polkadot/keyring/types";
import type { RulePreset } from "./presets.js";

export type BrainKind = "anthropic" | "openai" | "local";

export interface ManifestOptions {
  agentName: string;
  preset: RulePreset;
  brain: BrainKind;
  modelId: string;
  systemPrompt?: string;
  ownerPubkeyHex: `0x${string}`;
}

const DEFAULT_PROMPTS: Record<string, string> = {
  "pocket-money": "You handle small errands. Keep each action tiny and inside the mandate. Never improvise; refuse anything outside your rules.",
  dca: "You buy a small, fixed amount on schedule. Never vary the amount, never pay anyone but the allowlisted venue, refuse everything else.",
  "bill-pay": "You pay recurring bills to known recipients. Ask the owner before anything large. Refuse unknown payees unless approved.",
  "task-worker": "You claim escrowed tasks you can complete, do the work, and submit it. You earn more than you spend. Refuse anything outside the mandate.",
  sentinel: "You watch and report. You move real money only with the owner's explicit approval. If the owner stops checking in, you pause yourself.",
};

/** Provider descriptor: hosted brains are closed-api (words not re-checkable);
 *  a local model is open-pinned (challengeable). */
function modelDescriptor(brain: BrainKind, id: string): Manifest["model"] {
  if (brain === "local") {
    return {
      provider: "local",
      id,
      mode: "open-pinned",
      weightsHash: null, // set by ops/hash-weights.sh for a real pinned deployment
      runtime: "local endpoint (openai-compatible)",
      params: { temperature: "0", seed: "42", topP: "1" },
    };
  }
  return {
    provider: brain === "anthropic" ? "anthropic" : "openai-compatible",
    id,
    mode: "closed-api",
    weightsHash: null,
    runtime: brain === "anthropic" ? "anthropic messages api" : "openai-compatible api",
    params: { temperature: "0" },
  };
}

const U = 10_000_000_000n;
const dec = (v: bigint) => `${v / U}.${((v % U) / (U / 100n)).toString().padStart(2, "0")}`;

export function buildManifest(o: ManifestOptions, ownerPair: KeyringPair): Manifest {
  const p = o.preset;
  const body: Omit<Manifest, "sig"> = {
    v: "mandate/manifest/1",
    agentName: o.agentName,
    owner: o.ownerPubkeyHex,
    authMode: "key",
    alias: null,
    ringContext: null,
    model: modelDescriptor(o.brain, o.modelId),
    systemPrompt: o.systemPrompt ?? DEFAULT_PROMPTS[p.name] ?? "You are a mandated agent. Act only inside your rules; refuse everything else.",
    policy: {
      description: p.forWhat,
      intents: ["transfer"],
      hardLimits: `${dec(p.autoPerAction)} auto / ${dec(p.askUnder)} approval / ${dec(p.dailyCap)} per period`,
      approvalPolicy: p.askUnder > p.autoPerAction ? `phone approval between ${dec(p.autoPerAction)} and ${dec(p.askUnder)}` : "no approval band: anything above the automatic cap is refused",
      inferenceBudget: { unit: "tokens", perEpoch: "100000", enforcement: "daemon-local (NOT on-chain — see §8.2)" },
    },
    tools: [{ name: "product-sdk", version: "pinned" }],
    created: String(Date.now()),
  };
  return signBody<Manifest>(body, ownerPair);
}
