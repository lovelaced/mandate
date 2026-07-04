#!/usr/bin/env node
/**
 * mandated — the agent daemon.
 *
 * `up` runs the main loop: watchdog → plan → policy gate → execute
 * on-chain → receipt → confirm. QR pairing + statement/Bulletin transports
 * wire in next (the local record is written either way); the scripted DCA
 * planner stands in until the model adapters land.
 */
import { up } from "./up.js";

const args = process.argv.slice(2);
const cmd = args[0];

function flag(name: string, dflt?: string): string {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  if (dflt !== undefined) return dflt;
  console.error(`mandated: missing --${name}`);
  process.exit(2);
}

if (cmd === "up") {
  await up({
    ws: flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io"),
    hub: flag("hub") as `0x${string}`,
    mandateId: BigInt(flag("mandate")),
    suri: flag("suri", process.env.MANDATE_SESSION_SURI ?? "//Bob"),
    manifestPath: flag("manifest"),
    recordDir: flag("record", "./record"),
    walDir: flag("wal", "./private"),
    target: flag("target") as `0x${string}`,
    valuePlanck: BigInt(flag("value", "4000000000")), // 0.40 PAS
    intervalMs: Number(flag("interval", "1500")),
    maxActions: Number(flag("max-actions", "0")),
    devSeal: args.includes("--dev-seal"),
  });
  process.exit(0);
} else {
  console.log(`mandated — the Mandate agent daemon

USAGE
  mandated up --hub <H160> --mandate <id> --manifest <manifest.json> --target <H160>
              [--ws <endpoint>] [--suri <key>] [--record <dir>] [--value <planck>]
              [--interval <ms>] [--max-actions <n>] [--dev-seal]

The main loop refuses anything the mandate forbids, asks the chain which
band every action falls in, and writes a receipt for everything — including
refusals. Revoke the mandate and it halts on the next tick.`);
  process.exit(cmd ? 2 : 0);
}
