/**
 * A print shop the agent can buy from: Pointillé Press.
 *
 * The agent art-directs: the model fills a strict recipe schema in Pointillé's
 * own vocabulary (palette, gradient, shapes, dot grid), this module turns it
 * into a compact Pointillé recipe, and the order goes through the contract
 * like any other payment, with the recipe as its call data. The shop's page
 * reads the order back and prints exactly that recipe, so anyone can
 * re-derive the print from the transaction.
 */
import { encodeFunctionData, toHex, type Hex } from "viem";
import type { HubClient } from "../executor/hub.js";

export const PRESS_ABI = [
  { type: "function", name: "name", inputs: [], outputs: [{ type: "string" }], stateMutability: "pure" },
  { type: "function", name: "catalog", inputs: [], outputs: [{ type: "uint128[4]" }], stateMutability: "view" },
  { type: "function", name: "orderCount", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
  {
    type: "function",
    name: "order",
    inputs: [{ name: "size", type: "uint8" }, { name: "recipe", type: "bytes" }],
    outputs: [{ name: "id", type: "uint256" }],
    stateMutability: "payable",
  },
] as const;

export const SIZES = [
  { key: "card", label: "Card", paper: "3.5 × 2 in" },
  { key: "print", label: "Print", paper: "A4" },
  { key: "poster", label: "Poster", paper: "A2" },
  { key: "mural", label: "Mural", paper: "24 × 36 in" },
] as const;
export type SizeKey = (typeof SIZES)[number]["key"];

/** Pointillé's vocabularies (js/app.js in ~/git/pointille). */
export const GRADIENTS = ["mesh", "linear", "radial", "conic", "aurora", "rays"] as const;
export const SHAPES = ["orb", "ring", "blob", "square", "flower", "triangle", "moon", "heart", "waves", "ripples", "spiral", "fade", "clouds"] as const;
export const LATTICES = ["square", "hex", "brick", "polar"] as const;
export const DOTS = ["circle", "ring", "square", "diamond", "plus", "sparkle", "hexagon", "triangle", "dash", "heart"] as const;
export const FILLS = ["ink", "window", "mosaic", "confetti", "ramp", "mirror", "contrast"] as const;
export const MAX_RECIPE = 600;

export interface Shop {
  address: Hex;
  name: string;
  /** price of each size, in planck, in catalog order */
  prices: bigint[];
}

export async function loadShop(hub: HubClient, address: Hex): Promise<Shop> {
  const name = await hub.readContract<string>(address, PRESS_ABI, "name");
  const units = await hub.readContract<readonly bigint[]>(address, PRESS_ABI, "catalog");
  const prices = await Promise.all(units.map((u) => hub.toPlanck(u)));
  return { address: address.toLowerCase() as Hex, name, prices };
}

/** What the model hands over; every field required (strict tool schema). */
export interface PrintBrief {
  size: SizeKey;
  title: string;
  palette: string[];
  gradient: string;
  shapes: { type: string; x: number; y: number; size: number }[];
  dots: { lattice: string; shape: string; fill: string; density: number };
  ground: string;
  grain: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const r2 = (v: number) => Math.round(v * 100) / 100;
const hex = (c: string) => (/^#?[0-9a-f]{6}$/i.test(c.trim()) ? ("#" + c.trim().replace(/^#/, "").toLowerCase()) : null);
const pick = <T extends readonly string[]>(list: T, v: string, dflt: T[number]): T[number] =>
  (list as readonly string[]).includes(v) ? (v as T[number]) : dflt;

/**
 * The brief as a compact Pointillé recipe. The press page merges it over
 * Pointillé's base state and runs it through Pointillé's own sanitize, so
 * everything here is a subset of a Pointillé state plus a title. Recipe v1 has
 * no ink color: the press inks "ink" dots in the palette color that stands out
 * most from the ground.
 */
export function buildRecipe(brief: PrintBrief, seed: number): { recipe: Record<string, unknown>; bytes: Uint8Array } {
  const colors = brief.palette.map(hex).filter((c): c is string => c !== null).slice(0, 6);
  if (colors.length < 2) throw new Error("the palette needs at least two colors as #rrggbb");
  // Spread the color points around the sheet, turned by the seed, so mesh and
  // radial gradients have room to breathe.
  const turn = (seed % 360) * (Math.PI / 180);
  const stops = colors.map((c, i) => {
    const a = turn + (i / colors.length) * Math.PI * 2;
    const rr = colors.length > 3 && i % 2 ? 0.22 : 0.36;
    return { c, x: r2(0.5 + Math.cos(a) * rr), y: r2(0.5 + Math.sin(a) * rr) };
  });
  // Recipe format v1 keeps only what the art director chose. The press fills in
  // the rest by position: the first shape is soft (0.6) at full strength, the
  // others softer (0.4) at 0.7, all with rot 0 and par 0.3.
  const shapes = brief.shapes.slice(0, 3).map((s) => ({
    t: pick(SHAPES, s.type, "orb"),
    x: r2(clamp(s.x, 0, 1)),
    y: r2(clamp(s.y, 0, 1)),
    size: r2(clamp(s.size, 0.08, 0.7)),
  }));
  if (shapes.length === 0) shapes.push({ t: "orb", x: 0.5, y: 0.5, size: 0.36 });
  const ground = hex(brief.ground) ?? "#0d0a14";
  const recipe = {
    v: 1,
    t: brief.title.trim().slice(0, 40) || "Untitled",
    g: { type: pick(GRADIENTS, brief.gradient, "mesh"), stops, warp: 0.3 },
    focus: { x: shapes[0].x, y: shapes[0].y },
    shapes,
    d: {
      lattice: pick(LATTICES, brief.dots.lattice, "hex"),
      shape: pick(DOTS, brief.dots.shape, "circle"),
      fill: pick(FILLS, brief.dots.fill, "window"),
      density: Math.round(clamp(brief.dots.density, 20, 90)),
    },
    x: { bg: ground, grain: r2(clamp(brief.grain, 0, 0.5)) },
    seed: r2((seed % 1000) / 10),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(recipe));
  if (bytes.length > MAX_RECIPE) throw new Error(`the recipe is ${bytes.length} bytes, over the press's ${MAX_RECIPE}; use a shorter title or fewer colors`);
  return { recipe, bytes };
}

export function orderCallData(size: SizeKey, bytes: Uint8Array): Hex {
  const index = SIZES.findIndex((s) => s.key === size);
  if (index < 0) throw new Error(`unknown size ${size}`);
  return encodeFunctionData({ abi: PRESS_ABI, functionName: "order", args: [index, toHex(bytes)] });
}
