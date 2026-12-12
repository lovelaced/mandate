/**
 * Rule presets: the most common leashes, one word each. Every preset is
 * three numbers + a lifecycle, and always prints as one plain sentence —
 * the sentence IS the contract (the chain enforces exactly these values).
 */

import { formatAmount, toDecimal } from "./amount.js";
export interface RulePreset {
  name: string;
  forWhat: string;
  /** planck values (10^10 = 1 PAS/DOT-style unit here) */
  autoPerAction: bigint;
  askUnder: bigint;
  dailyCap: bigint;
  epochLenSec: bigint;
  /** 0 = no dead-man's switch */
  heartbeatSec: bigint;
  expiryDays: number;
}

const U = 10_000_000_000n; // 1.00 in planck

export const PRESETS: Record<string, RulePreset> = {
  "pocket-money": {
    name: "pocket-money",
    forWhat: "small errands like tips, fees and tiny purchases; it asks before anything bigger",
    autoPerAction: U / 2n, // 0.50
    askUnder: 5n * U,
    dailyCap: 10n * U,
    epochLenSec: 86_400n,
    heartbeatSec: 0n,
    expiryDays: 30,
  },
  dca: {
    name: "dca",
    forWhat: "scheduled small buys, forever quiet, hard weekly ceiling",
    autoPerAction: 1n * U,
    askUnder: 1n * U, // never asks: above auto = forbidden
    dailyCap: 10n * U,
    epochLenSec: 7n * 86_400n,
    heartbeatSec: 0n,
    expiryDays: 90,
  },
  "bill-pay": {
    name: "bill-pay",
    forWhat: "recurring bills to named recipients; big ones ask your phone",
    autoPerAction: 2n * U,
    askUnder: 50n * U,
    dailyCap: 60n * U,
    epochLenSec: 30n * 86_400n,
    heartbeatSec: 0n,
    expiryDays: 365,
  },
  "task-worker": {
    name: "task-worker",
    forWhat: "earns more than it spends: claims escrow jobs, pays only gas-scale fees",
    autoPerAction: U / 10n, // 0.10
    askUnder: 1n * U,
    dailyCap: 2n * U,
    epochLenSec: 86_400n,
    heartbeatSec: 0n,
    expiryDays: 60,
  },
  sentinel: {
    name: "sentinel",
    forWhat: "watches and reports; can move real money only with your fingerprint; auto-pauses if you vanish",
    autoPerAction: U / 2n,
    askUnder: 100n * U,
    dailyCap: 100n * U,
    epochLenSec: 86_400n,
    heartbeatSec: 7n * 86_400n,
    expiryDays: 180,
  },
};

/** A plain decimal for JSON ("0.50"); sentences use formatAmount ("0.50 PAS"). */
export function fmt(v: bigint): string {
  return toDecimal(v);
}

/** The one sentence that is the contract. */
export function sentence(p: RulePreset): string {
  const epochDays = Number(p.epochLenSec) / 86_400;
  const period = epochDays === 1 ? "a day" : epochDays === 7 ? "a week" : `${epochDays} days`;
  const ask =
    p.askUnder > p.autoPerAction
      ? `From ${formatAmount(p.autoPerAction)} to ${formatAmount(p.askUnder)} it asks your phone first.`
      : `It can never pay more than that, and it can't ask to.`;
  const heartbeat =
    p.heartbeatSec > 0n
      ? ` If you don't check in for ${Number(p.heartbeatSec) / 86_400} days, it pauses itself.`
      : "";
  return (
    `Your agent can spend up to ${formatAmount(p.autoPerAction)} per payment on its own. ${ask} ` +
    `It can never spend more than ${formatAmount(p.dailyCap)} in ${period}, no matter what. ` +
    `The mandate expires in ${p.expiryDays} days.${heartbeat}`
  );
}
