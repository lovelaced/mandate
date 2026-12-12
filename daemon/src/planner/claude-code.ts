/**
 * The Claude Code brain: the `claude` CLI under the owner's own login, with
 * nothing but Mandate's tools.
 *
 * Each turn runs `claude -p` with its built-in tools off (`--tools ""`), only
 * Mandate's local tool server (`--strict-mcp-config`), only Mandate's tools
 * allowed, none of the owner's settings, CLAUDE.md files or plugins
 * (`--setting-sources ""` plus a replacement system prompt), and the session
 * resumed so the conversation carries over. It runs in the agent's private
 * folder.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Brain } from "./claude-api.js";
import type { MandateTool } from "./tools.js";
import type { ToolServer } from "./mcp-http.js";

export interface ClaudeCodeOptions {
  tools: MandateTool[];
  server: ToolServer;
  system: string;
  model: string;
  /** private folder: holds the session id and the tool server config */
  dir: string;
  log: (line: string) => void;
  /** the CLI to run (default `claude`) */
  bin?: string;
  timeoutMs?: number;
}

export function claudeCodeBrain(o: ClaudeCodeOptions): Brain {
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const sessionPath = join(o.dir, "claude-code-session.json");
  const configPath = join(o.dir, "mcp.json");
  const allowed = o.tools.map((t) => `mcp__mandate__${t.name}`);
  let sessionId: string | null = existsSync(sessionPath) ? (JSON.parse(readFileSync(sessionPath, "utf8")).sessionId ?? null) : null;

  function run(prompt: string, resume: string | null): Promise<{ result: string; sessionId: string | null; isError: boolean }> {
    // The token changes every run of `mandated chat`, so the config is rewritten each turn.
    writeFileSync(
      configPath,
      JSON.stringify({ mcpServers: { mandate: { type: "http", url: o.server.url, headers: { Authorization: `Bearer ${o.server.token}` } } } }),
      { mode: 0o600 },
    );
    const args = [
      "-p", prompt,
      "--model", o.model,
      "--tools", "",
      "--strict-mcp-config", "--mcp-config", configPath,
      "--allowedTools", allowed.join(","),
      "--setting-sources", "",
      "--system-prompt", o.system,
      "--output-format", "json",
      ...(resume ? ["--resume", resume] : []),
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(o.bin ?? "claude", args, { cwd: o.dir, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill("SIGTERM"), o.timeoutMs ?? 300_000);
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (err += c));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        try {
          const j = JSON.parse(out) as { result?: string; session_id?: string; is_error?: boolean };
          resolve({ result: j.result ?? "", sessionId: j.session_id ?? null, isError: j.is_error === true });
        } catch {
          reject(new Error(`claude exited with ${code}: ${(err || out).trim().slice(0, 300)}`));
        }
      });
    });
  }

  return {
    label: `Claude (${o.model}) through Claude Code, under your login`,
    async reply(ownerText, notes) {
      // The CLI has no operator channel mid-conversation, so notes from Mandate
      // are marked as such ahead of the owner's words.
      const prompt = notes.length ? `[A note from Mandate, not from the owner. Since your last reply:\n${notes.join("\n")}]\n\n${ownerText}` : ownerText;
      let r;
      try {
        r = await run(prompt, sessionId);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return "I can't find the `claude` command on this computer. Install Claude Code and sign in, or use --brain api.";
        o.log(`claude failed: ${String(e).slice(0, 300)}`);
        if (sessionId) {
          // A session that can't be resumed (cleared, or from another machine): start a fresh one.
          sessionId = null;
          try {
            r = await run(prompt, null);
          } catch (e2) {
            return `I couldn't think just now: ${String(e2).slice(0, 160)}`;
          }
        } else {
          return `I couldn't think just now: ${String(e).slice(0, 160)}`;
        }
      }
      if (r.sessionId) {
        sessionId = r.sessionId;
        writeFileSync(sessionPath, JSON.stringify({ sessionId }), { mode: 0o600 });
      }
      if (r.isError) return r.result ? `I hit a problem: ${r.result.slice(0, 200)}` : "I hit a problem and couldn't answer.";
      return r.result.trim() || "Done.";
    },
  };
}
