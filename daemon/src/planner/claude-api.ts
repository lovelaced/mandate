/**
 * The API brain: Claude through the Anthropic API, with Mandate's tools.
 *
 * A manual tool loop rather than the SDK's runner, so every tool call is
 * logged and bounded here. The conversation is kept in the agent's private
 * folder (never in the public record) and sent whole each turn; the system
 * prompt and tools come first and never change, so they cache.
 *
 * Credentials: MANDATE_ANTHROPIC_KEY, else whatever the SDK finds on its own
 * (ANTHROPIC_API_KEY, or an `ant auth login` profile).
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { MandateTool } from "./tools.js";

export interface Brain {
  /** one turn: the owner's message (plus notes about what happened since), the agent's reply */
  reply(ownerText: string, notes: string[]): Promise<string>;
  readonly label: string;
}

type Param = Anthropic.Beta.Messages.BetaMessageParam;

export interface ClaudeApiOptions {
  tools: MandateTool[];
  system: string;
  model: string;
  effort: "low" | "medium" | "high";
  historyPath: string;
  /** a line for the operator's log */
  log: (line: string) => void;
  /** most tool rounds in one turn, so a confused model can't loop */
  maxRounds?: number;
}

export function claudeApiBrain(o: ClaudeApiOptions): Brain {
  const key = process.env.MANDATE_ANTHROPIC_KEY;
  const client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const tools: Anthropic.Beta.Messages.BetaTool[] = o.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    strict: true,
  }));
  const history: Param[] = existsSync(o.historyPath) ? JSON.parse(readFileSync(o.historyPath, "utf8")) : [];
  const save = () => writeFileSync(o.historyPath, JSON.stringify(history), { mode: 0o600 });
  const maxRounds = o.maxRounds ?? 8;

  return {
    label: `Claude (${o.model}) through the Anthropic API`,
    async reply(ownerText, notes) {
      const startLen = history.length;
      const done: string[] = []; // what the tools did this turn, in case the reply can't be finished
      const unfinished = (why: string) =>
        done.length ? `${why} Here's what I did before that:\n${done.join("\n")}` : why;
      history.push({ role: "user", content: ownerText });
      // What happened since the last reply (a request answered, a payment made)
      // comes from Mandate itself, so it goes in as an operator note after the
      // owner's words rather than in them.
      if (notes.length) history.push({ role: "system", content: `Since your last reply:\n${notes.join("\n")}` } as unknown as Param);
      for (let round = 0; round < maxRounds; round++) {
        let response: Anthropic.Beta.Messages.BetaMessage;
        try {
          response = await client.beta.messages.create({
            model: o.model,
            max_tokens: 16000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort: o.effort },
            cache_control: { type: "ephemeral" },
            system: o.system,
            tools,
            messages: history,
          });
        } catch (e) {
          // Nothing ran yet: forget the turn so the history stays replayable.
          // Something ran: keep it, so the next turn knows what was done.
          if (done.length === 0 && round === 0) history.length = startLen;
          save();
          if (e instanceof Anthropic.AuthenticationError) return unfinished("I can't reach my brain: the Anthropic API key was refused. Check MANDATE_ANTHROPIC_KEY.");
          if (e instanceof Anthropic.RateLimitError) return unfinished("I'm being rate limited by the Anthropic API. Try again in a minute.");
          if (e instanceof Anthropic.APIError) return unfinished(`I couldn't think just now (Anthropic API error ${e.status}). Try again in a minute.`);
          throw e;
        }
        history.push({ role: "assistant", content: response.content });
        if (response.stop_reason === "refusal") {
          save();
          return unfinished("I can't help with that one.");
        }
        if (response.stop_reason === "pause_turn") continue;
        const calls = response.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
        if (response.stop_reason !== "tool_use" || calls.length === 0) {
          save();
          const text = response.content
            .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
            .map((b) => b.text)
            .join("\n")
            .trim();
          return text || "Done.";
        }
        const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
        for (const call of calls) {
          const tool = byName.get(call.name);
          let content: string;
          let isError = false;
          if (!tool) {
            content = `There is no tool called ${call.name}.`;
            isError = true;
          } else {
            try {
              content = await tool.run((call.input ?? {}) as Record<string, unknown>);
            } catch (e) {
              content = `That didn't work: ${String(e).slice(0, 200)}`;
              isError = true;
            }
          }
          o.log(`tool ${call.name} ${JSON.stringify(call.input)} -> ${content.split("\n")[0].slice(0, 160)}`);
          if (call.name === "pay" || call.name === "pause") done.push(content.split("\n")[0]);
          results.push({ type: "tool_result", tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) });
        }
        history.push({ role: "user", content: results });
      }
      save();
      return unfinished("I got stuck working that out. Could you ask again, more simply?");
    },
  };
}
