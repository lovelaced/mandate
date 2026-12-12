import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData } from "viem";
import { buildRecipe, orderCallData, PRESS_ABI, MAX_RECIPE, type PrintBrief } from "../src/planner/shop.js";

const brief = (over: Partial<PrintBrief> = {}): PrintBrief => ({
  size: "print",
  title: "Late light",
  palette: ["#7A2E3A", "e0643a", "#f5b04f", "#fde9c4"],
  gradient: "rays",
  shapes: [{ type: "orb", x: 0.72, y: 0.68, size: 0.45 }],
  dots: { lattice: "hex", shape: "circle", fill: "ramp", density: 55 },
  ground: "#fbf1e1",
  grain: 0.25,
  ...over,
});

test("a brief becomes a compact Pointillé recipe", () => {
  const { recipe, bytes } = buildRecipe(brief(), 4242);
  const r: any = JSON.parse(new TextDecoder().decode(bytes));
  assert.equal(JSON.stringify(r), JSON.stringify(recipe));
  assert.equal(r.v, 1);
  assert.equal(r.t, "Late light");
  assert.deepEqual(r.g.stops.map((s: { c: string }) => s.c), ["#7a2e3a", "#e0643a", "#f5b04f", "#fde9c4"]);
  assert.equal(r.g.type, "rays");
  assert.deepEqual(r.shapes[0], { t: "orb", x: 0.72, y: 0.68, size: 0.45 });
  assert.deepEqual(r.d, { lattice: "hex", shape: "circle", fill: "ramp", density: 55 });
  assert.equal(r.x.bg, "#fbf1e1");
});

test("out-of-range and unknown values are clamped or replaced", () => {
  const { recipe } = buildRecipe(
    brief({
      gradient: "plaid",
      shapes: [{ type: "dragon", x: 3, y: -1, size: 9 }],
      dots: { lattice: "spiral", shape: "star", fill: "glitter", density: 400 },
      ground: "blue",
      grain: 7,
    }),
    1,
  );
  const r = recipe as any;
  assert.equal(r.g.type, "mesh");
  assert.deepEqual(r.shapes[0], { t: "orb", x: 1, y: 0, size: 0.7 });
  assert.deepEqual(r.d, { lattice: "hex", shape: "circle", fill: "window", density: 90 });
  assert.equal(r.x.bg, "#0d0a14");
  assert.equal(r.x.grain, 0.5);
});

test("a palette needs two real colors", () => {
  assert.throws(() => buildRecipe(brief({ palette: ["#ffffff", "pink"] }), 1), /at least two colors/);
});

test("the biggest brief still fits the press", () => {
  const { bytes } = buildRecipe(
    brief({
      title: "x".repeat(80),
      palette: ["#112233", "#445566", "#778899", "#aabbcc", "#ddeeff", "#123456", "#654321"],
      shapes: [
        { type: "spiral", x: 0.123456, y: 0.654321, size: 0.654321 },
        { type: "clouds", x: 0.2, y: 0.8, size: 0.4 },
        { type: "ripples", x: 0.8, y: 0.2, size: 0.3 },
        { type: "orb", x: 0.5, y: 0.5, size: 0.3 },
      ],
    }),
    987654,
  );
  assert.ok(bytes.length <= MAX_RECIPE, `${bytes.length} bytes`);
});

test("the order call carries the size and the recipe", () => {
  const { bytes } = buildRecipe(brief({ size: "poster" }), 7);
  const data = orderCallData("poster", bytes);
  const { functionName, args } = decodeFunctionData({ abi: PRESS_ABI, data });
  assert.equal(functionName, "order");
  assert.equal(args[0], 2);
  assert.equal(Buffer.from((args[1] as string).slice(2), "hex").toString("utf8"), new TextDecoder().decode(bytes));
});
