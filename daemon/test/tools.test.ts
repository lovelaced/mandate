import { test } from "node:test";
import assert from "node:assert/strict";
import type { Agent, Intent, PayOutcome, PayOptions } from "../src/executor/agent.js";
import { mandateTools, type ToolContext } from "../src/planner/tools.js";
import { plainText } from "../src/chat.js";

const SAM = "0x00000000000000000000000000000000000000aa";
const UNIT = 10_000_000_000n;

/** An agent whose contract pays up to 0.5 on its own and asks up to 5. */
function fakeAgent(calls: { intent: Intent; opts: PayOptions }[]): Agent {
  let seq = 0;
  return {
    receipts: [],
    async pay(intent: Intent, opts: PayOptions): Promise<PayOutcome> {
      calls.push({ intent, opts });
      const v = BigInt(intent.value);
      seq++;
      if (v > 5n * UNIT) return { kind: "refused", seq: String(seq), band: "forbidden", reason: "above approval cap", requestNumber: null };
      if (v > UNIT / 2n) return { kind: "asked", number: 7n, deadline: 1_800_000_000n };
      return { kind: "paid", seq: String(seq), txHash: "0xabc", requestNumber: null };
    },
    async checkpointIfDue() {},
  } as unknown as Agent;
}

function setup(max = 3) {
  const calls: { intent: Intent; opts: PayOptions }[] = [];
  const asked: bigint[] = [];
  const ctx: ToolContext = {
    agent: fakeAgent(calls),
    mandateId: 2n,
    contacts: new Map([["sam", SAM]]),
    paymentsThisTurn: { count: 0 },
    maxPaymentsPerMessage: max,
    onAsked: (_i, n) => asked.push(n),
    pause: null,
  };
  const pay = mandateTools(ctx).find((t) => t.name === "pay")!;
  return { ctx, calls, asked, pay };
}

test("the tool list has no way to approve, unpause, change limits or revoke", () => {
  const { ctx } = setup();
  const names = mandateTools(ctx).map((t) => t.name).sort();
  assert.deepEqual(names, ["list_contacts", "pay", "recent_activity", "status"]);
  const withPause = mandateTools({ ...ctx, pause: async () => "paused" }).map((t) => t.name);
  assert.ok(withPause.includes("pause"));
  for (const t of mandateTools(ctx)) assert.equal(t.inputSchema.additionalProperties, false);
});

test("a small payment to a named contact is paid, without waiting", async () => {
  const { calls, pay } = setup();
  const out = await pay.run({ to: "Sam", amount_pas: "0.3", reason: "coffee" });
  assert.match(out, /^Paid 0\.30 PAS to sam/);
  assert.equal(calls[0].intent.target, SAM);
  assert.equal(calls[0].intent.value, String(3n * UNIT / 10n));
  assert.equal(calls[0].intent.memo, "coffee");
  assert.deepEqual(calls[0].opts, { wait: false, replaceOpen: false });
});

test("a bigger payment opens a request and is followed, not paid", async () => {
  const { asked, pay } = setup();
  const out = await pay.run({ to: "sam", amount_pas: "3", reason: "a book" });
  assert.match(out, /request Nº 7 is now waiting for the owner's answer/);
  assert.match(out, /Nothing has been paid yet/);
  assert.deepEqual(asked, [7n]);
});

test("refusals come back in plain words", async () => {
  const { pay } = setup();
  const out = await pay.run({ to: "sam", amount_pas: "50", reason: "a bike" });
  assert.match(out, /^Refused, nothing was paid: it's more than this mandate can ever pay in one go/);
});

test("an unknown payee or a bad amount pays nothing", async () => {
  const { calls, pay } = setup();
  assert.match(await pay.run({ to: "Alex", amount_pas: "1", reason: "x" }), /I don't know who "Alex" is\. People this agent knows: sam/);
  assert.match(await pay.run({ to: "sam", amount_pas: "lots", reason: "x" }), /isn't an amount in PAS/);
  assert.match(await pay.run({ to: "sam", amount_pas: "0", reason: "x" }), /more than zero/);
  assert.equal(calls.length, 0);
});

test("a full address works without a contact", async () => {
  const { calls, pay } = setup();
  await pay.run({ to: "0x00000000000000000000000000000000000000BB", amount_pas: "0.1", reason: "x" });
  assert.equal(calls[0].intent.target, "0x00000000000000000000000000000000000000bb");
});

test("at most N payments per message from the owner", async () => {
  const { ctx, calls, pay } = setup(2);
  for (let i = 0; i < 3; i++) await pay.run({ to: "sam", amount_pas: "0.1", reason: "x" });
  assert.equal(calls.length, 2);
  ctx.paymentsThisTurn.count = 0; // the owner wrote again
  await pay.run({ to: "sam", amount_pas: "0.1", reason: "x" });
  assert.equal(calls.length, 3);
});

test("replies lose Markdown a chat app would show as symbols", () => {
  assert.equal(plainText("**Left:** 6.70 PAS\n* one\n# Heading\nrun `mandated unpause`"), "Left: 6.70 PAS\n- one\nHeading\nrun mandated unpause");
});
