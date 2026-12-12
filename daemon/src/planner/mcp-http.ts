/**
 * Mandate's tools as a local MCP server (JSON-RPC over HTTP, loopback only,
 * bearer token), so the Claude Code CLI can call the same tools the API brain
 * does, inside the one process that holds the agent's record.
 *
 * Only what Claude Code needs: initialize, tools/list, tools/call, ping. Each
 * POST carries one message or a batch and gets plain JSON back.
 */
import { createServer, type Server } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { MandateTool } from "./tools.js";

export interface ToolServer {
  url: string;
  token: string;
  close(): Promise<void>;
}

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Record<string, unknown> };

export async function serveTools(tools: MandateTool[], log: (line: string) => void): Promise<ToolServer> {
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  const byName = new Map(tools.map((t) => [t.name, t]));

  async function handle(m: Rpc): Promise<object | null> {
    if (m.id === undefined || m.id === null) return null; // a notification: no answer
    const ok = (result: object) => ({ jsonrpc: "2.0", id: m.id, result });
    switch (m.method) {
      case "initialize":
        return ok({
          protocolVersion: (m.params?.protocolVersion as string) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "mandate", version: "1.0.0" },
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      case "tools/call": {
        const name = String(m.params?.name ?? "");
        const tool = byName.get(name);
        if (!tool) return ok({ content: [{ type: "text", text: `There is no tool called ${name}.` }], isError: true });
        try {
          const text = await tool.run((m.params?.arguments ?? {}) as Record<string, unknown>);
          log(`tool ${name} ${JSON.stringify(m.params?.arguments ?? {})} -> ${text.split("\n")[0].slice(0, 160)}`);
          return ok({ content: [{ type: "text", text }] });
        } catch (e) {
          return ok({ content: [{ type: "text", text: `That didn't work: ${String(e).slice(0, 200)}` }], isError: true });
        }
      }
      default:
        return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } };
    }
  }

  const server: Server = createServer((req, res) => {
    const auth = Buffer.from(String(req.headers.authorization ?? ""));
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      chunks.push(c);
      if (chunks.reduce((n, b) => n + b.length, 0) > 1_000_000) req.destroy();
    });
    req.on("end", async () => {
      let body: Rpc | Rpc[];
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
        return;
      }
      const answers = (await Promise.all((Array.isArray(body) ? body : [body]).map(handle))).filter((a) => a !== null);
      if (answers.length === 0) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(body) ? answers : answers[0]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
