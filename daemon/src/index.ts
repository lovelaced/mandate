#!/usr/bin/env node
/**
 * mandated — the Mandate agent CLI.
 *
 * Runs agents (`up`), sets the leash in one word (`rules`), owns the kill
 * switches (`pause`/`revoke`/`heartbeat`), checks standing (`status`), and
 * teaches by example (`playbook`). Everything supports --json for scripts
 * and AI agents. General chain work (balances, staking, XCM, governance)
 * belongs to polkadot-cli (`dot`) — mandated does leashes, not chains.
 */
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady } from "@polkadot/util-crypto";
import type { Hex } from "viem";
import { up } from "./up.js";
import { createHubClient } from "./executor/hub.js";
import { PRESETS, sentence, fmt } from "./cli/presets.js";
import { RECIPES, renderRecipe } from "./cli/playbook.js";

const HELP = `mandated — run an AI agent on a leash it cannot break

USAGE
  mandated <command> [options]

COMMANDS
  up        Run the agent loop (watchdog → gate → execute → receipt)
  rules     Set the leash. One word for the common cases:
              mandated rules preset dca --mandate 1 [--allow <addr>]...
              mandated rules set --mandate 1 --auto 0.5 --ask-under 20 --daily 25
              mandated rules list                 (see all presets, in plain words)
  status    Is the mandate alive, and what may it do right now?
  pause     Stop the agent, reversibly (owner)
  unpause   Let a paused agent continue (owner)
  revoke    Kill the agent permanently; funds sweep home (owner)
  heartbeat Prove you're alive (feeds the dead-man's switch) (owner)
  playbook  Recipes: common things people run agents for, with commands
  help      This text

SHARED OPTIONS
  --ws <endpoint>    chain endpoint (default: Paseo Asset Hub Next)
  --hub <H160>       MandateHub contract address
  --mandate <id>     mandate number
  --suri <key>       signing key (owner key for rules/pause/revoke,
                     session key for up); or MANDATE_OWNER_SURI /
                     MANDATE_SESSION_SURI env
  --json             one machine-readable JSON object on stdout
  --dev-seal         chopsticks-style manual block sealing (local testing)

Amounts are plain decimals ("0.5" = half a unit). Every mutating command
prints the sentence it just made true — the sentence is the contract.
For everything else on chain, use polkadot-cli:  dot --help`;

const args = process.argv.slice(2);
const cmd = args[0];
const json = args.includes("--json");

function usage(msg: string): never {
  console.error(`mandated: ${msg}`);
  process.exit(2);
}
function flag(name: string, dflt?: string): string {
  const i = args.indexOf(`--${name}`);
  // reject a following token that is itself a flag (e.g. `--mandate --json`)
  if (i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith("--")) return args[i + 1];
  if (i >= 0) usage(`--${name} needs a value`);
  if (dflt !== undefined) return dflt;
  usage(`missing --${name}`);
}
function flagAll(name: string): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (a === `--${name}` && args[i + 1] && !args[i + 1].startsWith("--")) out.push(args[i + 1]);
  });
  return out;
}
function toPlanck(dec: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(dec)) usage(`amount "${dec}" must be a non-negative decimal like 0.5 or 20`);
  const [w, f = ""] = dec.split(".");
  return BigInt(w || "0") * 10_000_000_000n + BigInt((f + "0000000000").slice(0, 10));
}
function emit(obj: Record<string, unknown>) {
  if (json) console.log(JSON.stringify(obj));
}
function say(s: string) {
  if (!json) console.log(s);
}

async function ownerHub() {
  await cryptoWaitReady();
  const suri = flag("suri", process.env.MANDATE_OWNER_SURI ?? "//Alice");
  const pair = new Keyring({ type: "sr25519" }).addFromUri(suri);
  return createHubClient(
    flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io"),
    flag("hub") as Hex,
    pair,
    { devSeal: args.includes("--dev-seal") }
  );
}

if (cmd === "up") {
  await up({
    ws: flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io"),
    hub: flag("hub") as Hex,
    mandateId: BigInt(flag("mandate")),
    suri: flag("suri", process.env.MANDATE_SESSION_SURI ?? "//Bob"),
    manifestPath: flag("manifest"),
    recordDir: flag("record", "./record"),
    walDir: flag("wal", "./private"),
    target: flag("target") as Hex,
    valuePlanck: BigInt(flag("value", "4000000000")),
    intervalMs: Number(flag("interval", "1500")),
    maxActions: Number(flag("max-actions", "0")),
    devSeal: args.includes("--dev-seal"),
  });
  process.exit(0);
} else if (cmd === "rules") {
  const sub = args[1];
  if (sub === "list" || (!sub && json)) {
    emit({ ok: true, presets: Object.values(PRESETS).map((p) => ({ ...p, autoPerAction: fmt(p.autoPerAction), askUnder: fmt(p.askUnder), dailyCap: fmt(p.dailyCap), epochLenSec: Number(p.epochLenSec), heartbeatSec: Number(p.heartbeatSec), sentence: sentence(p) })) });
    if (!json)
      for (const p of Object.values(PRESETS)) {
        console.log(`${p.name} — ${p.forWhat}`);
        console.log(`  ${sentence(p)}\n`);
      }
    process.exit(0);
  }
  if (sub === "preset") {
    const p = PRESETS[args[2]];
    if (!p) {
      console.error(`mandated: unknown preset "${args[2]}" — try: ${Object.keys(PRESETS).join(", ")}`);
      process.exit(2);
    }
    const id = BigInt(flag("mandate"));
    const hub = await ownerHub();
    await hub.setCaps(id, p.dailyCap, p.autoPerAction, p.askUnder, false, p.epochLenSec);
    // Enforce the expiry and dead-man's-switch clauses the sentence prints —
    // otherwise they'd be decorative (audit finding D2).
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    await hub.setExpiry(id, nowSec + BigInt(p.expiryDays) * 86_400n);
    await hub.setHeartbeatEvery(id, p.heartbeatSec);
    const allowed = flagAll("allow");
    for (const a of allowed) await hub.setAllowlist(id, a as Hex, true);
    hub.destroy();
    emit({ ok: true, command: "rules", preset: p.name, mandate: String(id), allowed, sentence: sentence(p) });
    say(`rules set from preset "${p.name}"${allowed.length ? ` · allowed: ${allowed.join(", ")}` : ""}`);
    say(`\n  ${sentence(p)}\n\nThat sentence is now enforced by the chain.`);
    process.exit(0);
  }
  if (sub === "set") {
    const id = BigInt(flag("mandate"));
    const auto = toPlanck(flag("auto"));
    const ask = toPlanck(flag("ask-under", flag("auto")));
    const daily = toPlanck(flag("daily"));
    const epochDays = Number(flag("epoch-days", "1"));
    if (!Number.isInteger(epochDays) || epochDays < 1) usage("--epoch-days must be a whole number ≥ 1");
    const epoch = BigInt(epochDays * 86_400);
    const hub = await ownerHub();
    await hub.setCaps(id, daily, auto, ask, false, epoch);
    const expiryDays = Number(flag("expiry-days", "30"));
    if (Number.isInteger(expiryDays) && expiryDays > 0) {
      await hub.setExpiry(id, BigInt(Math.floor(Date.now() / 1000) + expiryDays * 86_400));
    }
    for (const a of flagAll("allow")) await hub.setAllowlist(id, a as Hex, true);
    hub.destroy();
    const s = `Your agent can spend up to ${flag("auto")} per payment on its own.` +
      (ask > auto ? ` From ${flag("auto")} to ${flag("ask-under")} it asks your phone first.` : ` It can never ask for more.`) +
      ` It can never spend more than ${flag("daily")} per ${epochDays} day(s), no matter what.` +
      ` The mandate expires in ${expiryDays} days.`;
    emit({ ok: true, command: "rules", mandate: String(id), sentence: s });
    say(`\n  ${s}\n\nThat sentence is now enforced by the chain.`);
    process.exit(0);
  }
  console.error(`mandated rules: use "preset <name>", "set", or "list"`);
  process.exit(2);
} else if (cmd === "status") {
  const id = BigInt(flag("mandate"));
  const hub = await ownerHub();
  const live = await hub.isLive(id);
  const probe = flag("target", "0x00000000000000000000000000000000000000AA") as Hex;
  const small = await hub.canExecute(id, probe, 1n).catch(() => null);
  hub.destroy();
  emit({ ok: true, command: "status", mandate: String(id), live, probeBand: small?.band ?? null });
  say(live ? `mandate #${id} is alive — the agent may act inside its rules` : `mandate #${id} is NOT live (paused, revoked, or expired) — the agent halts on its next tick`);
  process.exit(0);
} else if (cmd === "pause" || cmd === "unpause" || cmd === "revoke" || cmd === "heartbeat") {
  const id = BigInt(flag("mandate"));
  if (cmd === "revoke" && !args.includes("--yes")) {
    console.error("revoke is permanent: the mandate dies and remaining funds sweep back to the owner.\nAdd --yes to confirm.");
    process.exit(2);
  }
  const hub = await ownerHub();
  const { txHash } = await hub[cmd](id);
  hub.destroy();
  emit({ ok: true, command: cmd, mandate: String(id), txHash });
  const words: Record<string, string> = {
    pause: "paused — reversible with `mandated unpause`",
    unpause: "unpaused — the agent may continue",
    revoke: "REVOKED — permanent; remaining funds swept back to you; the agent halts on its next tick",
    heartbeat: "heartbeat recorded — the dead-man's switch is reset",
  };
  say(`mandate #${id}: ${words[cmd]}`);
  process.exit(0);
} else if (cmd === "playbook") {
  const pick = args[1] && !args[1].startsWith("--") ? RECIPES.filter((r) => r.id === args[1]) : RECIPES;
  if (pick.length === 0) {
    console.error(`mandated: unknown recipe — try: ${RECIPES.map((r) => r.id).join(", ")}`);
    process.exit(2);
  }
  emit({ ok: true, command: "playbook", recipes: pick });
  if (!json) {
    say("What people run agents for. `dot` handles general chain work; mandated handles the leash.\n");
    for (const r of pick) say(renderRecipe(r) + "\n");
  }
  process.exit(0);
} else {
  console.log(HELP);
  process.exit(cmd && cmd !== "help" ? 2 : 0);
}
