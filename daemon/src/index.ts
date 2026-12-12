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
import { hashBody } from "@mandate/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { up } from "./up.js";
import { chat, terminalTransport } from "./chat.js";
import { contactTransport } from "./transports/contact.js";
import { createHubClient } from "./executor/hub.js";
import { PRESETS, sentence, fmt } from "./cli/presets.js";
import { parseAmount, formatAmount, toDecimal, parseDuration, formatDuration, AmountError } from "./cli/amount.js";
import { RECIPES, renderRecipe, renderPreamble, PREAMBLE } from "./cli/playbook.js";
import { buildManifest, type BrainKind } from "./cli/manifest.js";

const HELP = `mandated: run an AI agent on a leash it can't break

USAGE
  mandated <command> [options]

COMMANDS
  create    Issue a mandate: build+sign the rulebook, createMandate on-chain
              mandated create --hub <H160> --session <H160> --preset dca \\
                --brain anthropic --model-id claude-opus-5-5 --fund 30
  up        Run the scripted agent: one fixed payment on a schedule
              mandated up --mandate 1 --target <addr> --value 0.5 --interval 1d
  chat      Talk to the AI agent; it pays within the mandate's limits
              mandated chat --mandate 1 --manifest record/manifest.json
                [--brain api|claude-code] [--contacts contacts.json]
                [--guardian-suri <key>]   (lets "stop" pause the mandate)
                [--via contact --bot <pca bot> [--pca <checkout>]]  (talk from the Polkadot app)
                [--shop <address>]        (a print shop it may buy from)
  rules     Set the leash. One word for the common cases:
              mandated rules preset dca --mandate 1 [--allow <addr>]...
              mandated rules set --mandate 1 --auto 0.5 --ask-under 20 --daily 25
              mandated rules list                 (see all presets, in plain words)
  status    Is the mandate live, how much does it hold, and what may it spend now?
  pause     Stop the agent, reversibly (owner or a linked phone)
  unpause   Let a paused agent continue (owner only)
  revoke    Kill the agent permanently; funds sweep home (owner or a linked phone)
  requests  The agent's open request for approval, in plain words
  approve   Approve the open request (owner or a linked phone)
  decline   Decline the open request (owner or a linked phone)
  phone     Link the Mandate app on your phone:
              mandated phone invite --mandate 1     (owner; prints a QR to scan)
              mandated phone accept --invite <code> (a test key stands in for the phone)
              mandated phone unlink --mandate 1 --phone <H160>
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
                     (up: one object per event, one per line)
  --dev-seal         chopsticks-style manual block sealing (local testing)

Amounts are in PAS: 0.5 is half a PAS, and "0.5 PAS" works too. Scripts that
count in planck can write 5000000000planck. Times take units: 30s, 15m, 2h, 1d.
Every command that changes a mandate prints the sentence it just made true,
and that sentence is what the contract enforces.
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
/** An amount flag, in PAS, as planck. */
function amountFlag(name: string, dflt?: string): bigint {
  try {
    return parseAmount(flag(name, dflt), name);
  } catch (e) {
    if (e instanceof AmountError) usage(e.message);
    throw e;
  }
}
/** A duration flag, in milliseconds; a bare number is read in `bare` units. */
function durationFlag(name: string, dflt: string, bare: "ms" | "s"): number {
  try {
    return parseDuration(flag(name, dflt), name, bare);
  } catch (e) {
    if (e instanceof AmountError) usage(e.message);
    throw e;
  }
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

if (cmd === "create") {
  await cryptoWaitReady();
  const suri = flag("suri", process.env.MANDATE_OWNER_SURI ?? "//Alice");
  const owner = new Keyring({ type: "sr25519" }).addFromUri(suri);
  const ownerPubkey = ("0x" + Buffer.from(owner.publicKey).toString("hex")) as Hex;
  const presetName = flag("preset");
  const p = PRESETS[presetName];
  if (!p) usage(`unknown preset "${presetName}". Try one of: ${Object.keys(PRESETS).join(", ")}`);
  const brain = flag("brain", "local") as BrainKind;
  if (!["anthropic", "openai", "local"].includes(brain)) usage(`--brain must be anthropic | openai | local`);
  const session = flag("session") as Hex;
  if (!/^0x[0-9a-fA-F]{40}$/.test(session)) usage(`--session must be the session key's contract address (0x and 40 hex digits). Get it with: dot account inspect <session> --json`);
  const recordDir = flag("record", "./record");

  // 1. build + sign the rulebook, write it locally
  const manifest = buildManifest(
    {
      agentName: flag("name", `${presetName}-agent`),
      preset: p,
      brain,
      modelId: flag("model-id", brain === "local" ? "llama-3.3-70b-instruct-q4_K_M" : brain === "anthropic" ? "claude-opus-5-5" : "gpt-4o"),
      ownerPubkeyHex: ownerPubkey,
    },
    owner
  );
  mkdirSync(recordDir, { recursive: true });
  const manifestPath = join(recordDir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const manifestHash = hashBody(manifest);

  // 2. createMandate on-chain, binding the rulebook hash
  const hub = await ownerHub();
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const guardian = flag("guardian", "0x0000000000000000000000000000000000000000") as Hex;
  if (!/^0x[0-9a-fA-F]{40}$/.test(guardian)) usage(`--guardian must be the pause key's contract address (0x and 40 hex digits)`);
  const { id, txHash } = await hub.createMandate({
    guardian,
    sessionKey: session,
    manifestHash,
    manifestCid: flag("manifest-cid", "local/manifest.json"),
    expiry: nowSec + BigInt(p.expiryDays) * 86_400n,
    heartbeatEvery: p.heartbeatSec,
    epochLen: p.epochLenSec,
    capPerEpoch: p.dailyCap,
    autoCapPerAction: p.autoPerAction,
    approvalCapPerAction: p.askUnder,
    approveUnknownTargets: false,
    fund: amountFlag("fund", "0"),
  });
  const allowed = flagAll("allow");
  for (const a of allowed) await hub.setAllowlist(id, a as Hex, true);
  hub.destroy();

  const funded = amountFlag("fund", "0");
  emit({ ok: true, command: "create", mandate: String(id), txHash, session, manifestHash, manifestPath, allowed, preset: p.name, sentence: sentence(p), fund: toDecimal(funded), fundPlanck: String(funded) });
  say(`mandate #${id} created. Its rulebook is signed, and the contract holds its fingerprint (${manifestPath})`);
  say(funded > 0n ? `  it holds ${formatAmount(funded)} for the agent to spend` : `  it holds nothing, so the agent has nothing to spend (--fund sets how much it starts with)`);
  say(`  session key ${session}`);
  if (allowed.length) say(`  allowed: ${allowed.join(", ")}`);
  say(`\n  ${sentence(p)}\n\nThat sentence is now enforced by the chain.`);
  say(
    brain === "anthropic"
      ? `\nNext, talk to it:  mandated chat --hub ${flag("hub")} --mandate ${id} --manifest ${manifestPath}`
      : `\nNext:  mandated up --hub ${flag("hub")} --mandate ${id} --manifest ${manifestPath} --target <addr> --value <PAS per payment, like 0.5>`,
  );
  process.exit(0);
} else if (cmd === "up") {
  try {
    await up({
    ws: flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io"),
    hub: flag("hub") as Hex,
    mandateId: BigInt(flag("mandate")),
    suri: flag("suri", process.env.MANDATE_SESSION_SURI ?? "//Bob"),
    manifestPath: flag("manifest"),
    recordDir: flag("record", "./record"),
    walDir: flag("wal", "./private"),
    target: flag("target") as Hex,
    valuePlanck: amountFlag("value", "0.4"),
    intervalMs: durationFlag("interval", "1.5s", "ms"),
    maxActions: Number(flag("max-actions", "0")),
    devSeal: args.includes("--dev-seal"),
    json,
    approvalWaitSecs: Math.round(durationFlag("approval-wait", "10m", "s") / 1000),
  });
  } catch (e) {
    if (/already running this agent's record/.test(String(e))) usage(String((e as Error).message));
    throw e;
  }
  process.exit(0);
} else if (cmd === "chat") {
  const hasKey = Boolean(process.env.MANDATE_ANTHROPIC_KEY || process.env.ANTHROPIC_API_KEY);
  const brain = flag("brain", hasKey ? "api" : "claude-code");
  if (brain !== "api" && brain !== "claude-code") usage(`--brain must be api or claude-code`);
  const effort = flag("effort", "medium");
  if (!["low", "medium", "high"].includes(effort)) usage(`--effort must be low, medium or high`);
  const max = Number(flag("max-payments-per-message", "3"));
  if (!Number.isInteger(max) || max < 0) usage(`--max-payments-per-message must be a whole number`);
  const home = process.env.HOME ?? ".";
  const via = flag("via", "terminal");
  if (via !== "terminal" && via !== "contact") usage("--via must be terminal or contact");
  try {
    await chat(
      {
        ws: flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io"),
        hub: flag("hub") as Hex,
        mandateId: BigInt(flag("mandate")),
        suri: flag("suri", process.env.MANDATE_SESSION_SURI ?? "//Bob"),
        manifestPath: flag("manifest"),
        recordDir: flag("record", "./record"),
        walDir: flag("wal", "./private"),
        devSeal: args.includes("--dev-seal"),
        brain,
        model: flag("model", "claude-opus-5-5"),
        effort: effort as "low" | "medium" | "high",
        contactsPath: flag("contacts", join(home, ".config", "mandate", "contacts.json")),
        guardianSuri: args.includes("--guardian-suri") ? flag("guardian-suri") : (process.env.MANDATE_GUARDIAN_SURI ?? null),
        maxPaymentsPerMessage: max,
        approvalWaitSecs: Math.round(durationFlag("approval-wait", "10m", "s") / 1000),
        verbose: !args.includes("--quiet"),
        shopAddress: args.includes("--shop") ? (flag("shop") as Hex) : null,
      },
      via === "contact"
        ? contactTransport({
            bot: flag("bot"),
            pcaDir: args.includes("--pca") ? flag("pca") : null,
            startBot: !args.includes("--bot-running"),
            botLogPath: flag("bot-log", join(home, ".pca", "bots", flag("bot"), "mandate-run.log")),
            log: (line) => {
              if (!args.includes("--quiet")) console.error(`mandated: ${line}`);
            },
          })
        : terminalTransport(),
    );
  } catch (e) {
    usage(String((e as Error).message ?? e));
  }
  process.exit(0);
} else if (cmd === "rules") {
  const sub = args[1];
  if (sub === "list" || (!sub && json)) {
    emit({ ok: true, presets: Object.values(PRESETS).map((p) => ({ ...p, autoPerAction: fmt(p.autoPerAction), askUnder: fmt(p.askUnder), dailyCap: fmt(p.dailyCap), epochLenSec: Number(p.epochLenSec), heartbeatSec: Number(p.heartbeatSec), sentence: sentence(p) })) });
    if (!json)
      for (const p of Object.values(PRESETS)) {
        console.log(`${p.name}: ${p.forWhat}`);
        console.log(`  ${sentence(p)}\n`);
      }
    process.exit(0);
  }
  if (sub === "preset") {
    const p = PRESETS[args[2]];
    if (!p) {
      console.error(`mandated: unknown preset "${args[2]}". Try one of: ${Object.keys(PRESETS).join(", ")}`);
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
    const auto = amountFlag("auto");
    const ask = amountFlag("ask-under", flag("auto"));
    const daily = amountFlag("daily");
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
    const period = epochDays === 1 ? "a day" : epochDays === 7 ? "a week" : `${epochDays} days`;
    const s = `Your agent can spend up to ${formatAmount(auto)} per payment on its own.` +
      (ask > auto ? ` From ${formatAmount(auto)} to ${formatAmount(ask)} it asks your phone first.` : ` It can never pay more than that, and it can't ask to.`) +
      ` It can never spend more than ${formatAmount(daily)} in ${period}, no matter what.` +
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
  const st = await hub.standing(id);
  hub.destroy();
  const now = BigInt(Math.floor(Date.now() / 1000));
  const left = st.capPerEpoch > st.spentThisEpoch ? st.capPerEpoch - st.spentThisEpoch : 0n;
  const date = (sec: bigint) => new Date(Number(sec) * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const clock = (sec: bigint) => new Date(Number(sec) * 1000).toISOString().slice(11, 16) + " UTC";
  const per = st.epochLen === 86_400n ? "per day" : st.epochLen === 604_800n ? "per week" : `per ${formatDuration(Number(st.epochLen) * 1000)}`;
  emit({
    ok: true, command: "status", mandate: String(id), live, paused: st.paused, revoked: st.revoked, probeBand: small?.band ?? null,
    balance: toDecimal(st.balance), autoPerPayment: toDecimal(st.autoCapPerAction), askUpTo: toDecimal(st.approvalCapPerAction),
    capPerPeriod: toDecimal(st.capPerEpoch), spentThisPeriod: toDecimal(st.spentThisEpoch), periodSeconds: String(st.epochLen),
    periodEnds: String(st.epochEnds), expiry: String(st.expiry),
    balancePlanck: String(st.balance), spentThisPeriodPlanck: String(st.spentThisEpoch),
  });
  if (!json) {
    const why = st.revoked ? "revoked for good" : st.paused ? "paused. Undo it with `mandated unpause`" : now >= st.expiry ? `past its end date (${date(st.expiry)})` : "stopped because nobody checked in on time";
    say(live ? `mandate #${id} is live: the agent may act inside its rules` : `mandate #${id} isn't live: ${why}. The agent stops at its next check.`);
    say(`  holds        ${formatAmount(st.balance)}`);
    say(`  on its own   up to ${formatAmount(st.autoCapPerAction)} per payment, to allowed addresses`);
    say(st.approvalCapPerAction > st.autoCapPerAction ? `  asks you     from ${formatAmount(st.autoCapPerAction)} up to ${formatAmount(st.approvalCapPerAction)}` : `  asks you     never; anything bigger is refused`);
    say(`  ${per.padEnd(12)} ${formatAmount(st.spentThisEpoch)} spent of ${formatAmount(st.capPerEpoch)}, ${formatAmount(left)} left until ${clock(st.epochEnds)}${st.epochEnds - now > 86_400n ? ` on ${date(st.epochEnds)}` : ""}`);
    if (!st.revoked) say(`  ends         ${date(st.expiry)}`);
  }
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
    pause: "paused. Undo it with `mandated unpause`",
    unpause: "unpaused. The agent may continue",
    revoke: "revoked for good. The money left in it went back to you, and the agent stops at its next check",
    heartbeat: "check-in recorded. The dead-man's switch starts counting again",
  };
  say(`mandate #${id}: ${words[cmd]}`);
  process.exit(0);
} else if (cmd === "requests" || cmd === "approve" || cmd === "decline") {
  const id = BigInt(flag("mandate"));
  const hub = await ownerHub();
  const req = await hub.approvalRequestOf(id);
  const utc = (sec: bigint) => new Date(Number(sec) * 1000).toISOString().slice(11, 16) + " UTC";
  const plain = `pay ${formatAmount(req.value)} to ${req.target}${req.dataHash === "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470" ? "" : " with a contract call"}`;
  if (cmd === "requests") {
    hub.destroy();
    emit({ ok: true, command: "requests", mandate: String(id), number: String(req.number), state: req.state, target: req.target, value: toDecimal(req.value), valuePlanck: String(req.value), deadline: String(req.deadline), requestHash: req.hash });
    if (req.number === 0n) say(`mandate #${id}: the agent has not asked for anything yet`);
    else if (req.state === "open") say(`mandate #${id}, request Nº ${req.number}: ${plain}. Waiting for an answer until ${utc(req.deadline)}.\n  mandated approve --mandate ${id}    or    mandated decline --mandate ${id}`);
    else say(`mandate #${id}, request Nº ${req.number} (${plain}): ${req.state}`);
    process.exit(0);
  }
  const number = BigInt(flag("request", String(req.number)));
  if (req.state !== "open" && !(cmd === "decline" && req.state === "approved")) {
    hub.destroy();
    usage(`request Nº ${req.number} is ${req.state}; there is nothing to ${cmd}`);
  }
  let txHash: string;
  try {
    ({ txHash } = cmd === "approve" ? await hub.approveRequest(id, number) : await hub.declineRequest(id, number));
  } catch (e) {
    hub.destroy();
    if (/REVERTED/.test(String(e))) usage(`the contract refused to ${cmd} request Nº ${number}. Only the owner key or a phone linked to mandate #${id} can answer it, and only while it's open.`);
    throw e;
  }
  hub.destroy();
  emit({ ok: true, command: cmd, mandate: String(id), number: String(number), txHash });
  say(cmd === "approve" ? `approved request Nº ${number}: ${plain}. The agent pays it on its next check.` : `declined request Nº ${number}. Nothing is paid.`);
  process.exit(0);
} else if (cmd === "phone") {
  const sub = args[1];
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
  if (sub === "invite") {
    const id = BigInt(flag("mandate"));
    const app = flag("app", "mandateapp.paseo");
    const hours = Number(flag("hours", "1"));
    if (!(hours > 0 && hours <= 24)) usage("--hours must be between 0 and 24");
    const secret = generatePrivateKey();
    const inviteKey = privateKeyToAccount(secret).address;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + Math.round(hours * 3600));
    const hub = await ownerHub();
    const { txHash } = await hub.invitePhone(id, inviteKey, deadline);
    hub.destroy();
    const code = `${id}.${secret.slice(2)}`;
    const link = `polkadotapp://${app}/#/link?hub=${flag("hub")}&code=${code}`;
    emit({ ok: true, command: "phone invite", mandate: String(id), inviteKey, deadline: String(deadline), link, code, txHash });
    if (!json) {
      const { renderQrCode } = await import("@parity/product-sdk-terminal");
      say(`Scan this with your phone's camera to open Mandate in the Polkadot app and link it to mandate #${id}:\n`);
      say(await renderQrCode(link));
      say(`Or answer from a computer paired with your phone (phone-cli/):  mandate-phone pair --hub ${flag("hub")} --invite ${code}`);
      say(`The invite works once, until ${new Date(Number(deadline) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC. Anyone who sees the QR can use it before you do, so keep it to yourself.`);
    }
    process.exit(0);
  }
  if (sub === "accept") {
    // A local key stands in for the phone (testing and CI). The real phone
    // accepts in the Mandate app, or through `mandated phone pair`.
    const [idStr, hexKey] = flag("invite").split(".");
    if (!idStr || !/^[0-9a-f]{64}$/.test(hexKey ?? "")) usage("--invite must be the code `mandated phone invite` printed");
    const id = BigInt(idStr);
    await cryptoWaitReady();
    const suri = flag("suri", process.env.MANDATE_PHONE_SURI ?? "//Charlie");
    const phonePair = new Keyring({ type: "sr25519" }).addFromUri(suri);
    const hub = createHubClient(flag("ws", "wss://paseo-asset-hub-next-rpc.polkadot.io"), flag("hub") as Hex, phonePair, { devSeal: args.includes("--dev-seal") });
    const phone = await hub.myAddress();
    const digest = await hub.phoneInviteDigest(id, phone);
    const sig = await privateKeyToAccount(`0x${hexKey}`).signMessage({ message: { raw: digest } });
    const { txHash } = await hub.acceptPhone(id, sig);
    hub.destroy();
    emit({ ok: true, command: "phone accept", mandate: String(id), phone, txHash });
    say(`TEST KEY standing in for a phone: ${phone} is now linked to mandate #${id}. It can approve, decline, pause and revoke.`);
    process.exit(0);
  }
  if (sub === "unlink") {
    const id = BigInt(flag("mandate"));
    const phone = flag("phone") as Hex;
    const hub = await ownerHub();
    const { txHash } = await hub.unlinkPhone(id, phone);
    hub.destroy();
    emit({ ok: true, command: "phone unlink", mandate: String(id), phone, txHash });
    say(`${phone} is no longer linked to mandate #${id}. Any open request was cancelled.`);
    process.exit(0);
  }
  usage(`phone: use "invite", "accept" or "unlink"`);
} else if (cmd === "playbook") {
  const pick = args[1] && !args[1].startsWith("--") ? RECIPES.filter((r) => r.id === args[1]) : RECIPES;
  if (pick.length === 0) {
    console.error(`mandated: unknown recipe. Try one of: ${RECIPES.map((r) => r.id).join(", ")}`);
    process.exit(2);
  }
  emit({ ok: true, command: "playbook", preamble: PREAMBLE, recipes: pick });
  if (!json) {
    say("What people run agents for. `dot` handles general chain work; mandated handles the leash.\n");
    if (pick.length > 1) say(renderPreamble() + "\n");
    for (const r of pick) say(renderRecipe(r) + "\n");
  }
  process.exit(0);
} else {
  console.log(HELP);
  process.exit(cmd && cmd !== "help" ? 2 : 0);
}
