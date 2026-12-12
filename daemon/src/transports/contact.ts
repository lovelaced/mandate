/**
 * Chat with the agent from the Polkadot app: a polkadot-chat-agents (pca) bot
 * in bridge mode carries the conversation, and this transport drives it.
 *
 * The bot is a contact in the app's Chats. It handles the network side (the
 * Statement Store, encryption, the allowlist) and exposes a local HTTP bridge:
 * `/inbound` long-polls leased deliveries, `/send` replies, `/inbound/ack`
 * finishes a delivery, `/typing` shows the agent is working. Only accounts on
 * the bot's allowlist ever reach the bridge, so the allowlist is the owner
 * rule.
 */
import { readFileSync, openSync } from "node:fs";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { Transport } from "../chat.js";

export interface ContactOptions {
  /** the pca bot's local name (~/.pca/bots/<bot>) */
  bot: string;
  /** how to start the bot: a pca checkout's directory, or null to run `pca` from PATH; skipped when startBot is false */
  pcaDir: string | null;
  startBot: boolean;
  /** where the bot's own output goes */
  botLogPath: string;
  log: (line: string) => void;
}

interface Delivery {
  delivery_id: string;
  lease_id: string;
  chat_id: string;
  text?: string;
}

export function contactTransport(o: ContactOptions): Transport {
  const home = process.env.HOME ?? ".";
  const cfg = JSON.parse(readFileSync(join(home, ".pca", "bots", o.bot, "config.json"), "utf8")) as {
    bridgePort: number;
    bridgeToken: string;
    allow: string[];
    username?: string;
  };
  const base = `http://127.0.0.1:${cfg.bridgePort}`;
  const headers = { authorization: `Bearer ${cfg.bridgeToken}`, "content-type": "application/json" };
  const owners = cfg.allow.map((a) => a.replace(/^0x/, "").toLowerCase());
  let lastChat: string | null = owners[0] ?? null;
  let stopped = false;
  let poll: AbortController | null = null;
  let child: ChildProcess | null = null;

  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text().catch(() => "")}`.slice(0, 200));
    return r.json().catch(() => ({}));
  };

  async function healthy(): Promise<boolean> {
    try {
      const r = await fetch(`${base}/health`, { headers });
      return r.ok;
    } catch {
      return false;
    }
  }

  async function startBot() {
    if (await healthy()) {
      o.log(`chat bot ${cfg.username ?? o.bot} is already running`);
      return;
    }
    const out = openSync(o.botLogPath, "a");
    const [cmd, args] = o.pcaDir ? [process.execPath, [join(o.pcaDir, "bot-core", "cli.mjs"), "run", o.bot]] : ["pca", ["run", o.bot]];
    // its own process group: pca's CLI starts the bot runtime as a child, and stop() ends both
    child = spawn(cmd, args as string[], { stdio: ["ignore", out, out], detached: true });
    child.on("exit", (code) => {
      if (!stopped) o.log(`chat bot exited (${code}); see ${o.botLogPath}`);
    });
    for (let i = 0; i < 60 && !stopped; i++) {
      if (await healthy()) {
        o.log(`chat bot ${cfg.username ?? o.bot} is running`);
        return;
      }
      await new Promise((res) => setTimeout(res, 1000));
    }
    throw new Error(`the chat bot didn't start; see ${o.botLogPath}`);
  }

  return {
    async run(handle) {
      if (o.startBot) await startBot();
      else if (!(await healthy())) throw new Error(`the chat bot ${o.bot} isn't running; start it with \`pca run ${o.bot}\` or drop --bot-running`);
      while (!stopped) {
        let items: Delivery[] = [];
        try {
          poll = new AbortController();
          const r = await fetch(`${base}/inbound?wait=25&limit=5`, { headers, signal: poll.signal });
          const body = r.ok ? await r.json() : [];
          items = Array.isArray(body) ? body : (body.deliveries ?? []);
        } catch (e) {
          if (stopped) break;
          o.log(`bridge unreachable (${String(e).slice(0, 80)}); retrying`);
          await new Promise((res) => setTimeout(res, 3000));
          continue;
        }
        for (const d of items) {
          if (stopped) break;
          const text = (d.text ?? "").trim();
          if (!text) {
            await post("/inbound/ack", { delivery_id: d.delivery_id, lease_id: d.lease_id }).catch(() => undefined);
            continue;
          }
          lastChat = d.chat_id;
          o.log(`message from ${d.chat_id.slice(0, 8)}…: ${JSON.stringify(text).slice(0, 120)}`);
          // Keep the typing signal and the lease alive while the brain works.
          const typing = setInterval(() => {
            post("/typing", { chat_id: d.chat_id }).catch(() => undefined);
            post("/inbound/renew", { delivery_id: d.delivery_id, lease_id: d.lease_id }).catch(() => undefined);
          }, 8000);
          post("/typing", { chat_id: d.chat_id }).catch(() => undefined);
          let reply: string;
          try {
            reply = await handle(text);
          } finally {
            clearInterval(typing);
          }
          await post("/send", { chat_id: d.chat_id, text: reply });
          await post("/inbound/ack", { delivery_id: d.delivery_id, lease_id: d.lease_id });
        }
      }
    },
    async send(text) {
      if (!lastChat) return;
      await post("/send", { chat_id: lastChat, text }).catch((e) => o.log(`couldn't send: ${String(e).slice(0, 120)}`));
    },
    stop() {
      stopped = true;
      poll?.abort();
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGINT");
        } catch {
          child.kill("SIGINT");
        }
      }
    },
  };
}
