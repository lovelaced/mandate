/**
 * Guilloché line-work — the engraving on the instrument. Parametric,
 * generated in-app (no images, nothing fetched), deterministic from a
 * seed so an agent's rosette is derived from its own public key: the
 * identity literally draws its own engraving.
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFromHex(hex: string): number {
  let s = 0;
  for (let i = 2; i < Math.min(hex.length, 18); i++) {
    s = (s * 31 + hex.charCodeAt(i)) >>> 0;
  }
  return s || 1;
}

/** A lathe band: interfering sine strands across a width, like the
 *  border engraving of a banknote. Returns SVG path `d` strings. */
export function bandPaths(width: number, height: number, strands = 14, seed = 7): string[] {
  const rnd = mulberry32(seed);
  const paths: string[] = [];
  const mid = height / 2;
  const f1 = 2 + Math.floor(rnd() * 3);
  const f2 = 5 + Math.floor(rnd() * 4);
  for (let s = 0; s < strands; s++) {
    const phase = (s / strands) * Math.PI * 2;
    const a1 = height * (0.16 + 0.22 * Math.sin(phase * 1.7));
    const a2 = height * 0.1 * Math.cos(phase * 2.3);
    let d = "";
    const steps = 160;
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * width;
      const t = (i / steps) * Math.PI * 2;
      const y = mid + a1 * Math.sin(f1 * t + phase) + a2 * Math.sin(f2 * t - phase * 2);
      d += (i === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
    }
    paths.push(d);
  }
  return paths;
}

/** A rosette: harmonic rings, the round engraving under a seal. */
export function rosettePaths(radius: number, rings = 10, seed = 7): string[] {
  const rnd = mulberry32(seed);
  const paths: string[] = [];
  const f1 = 5 + Math.floor(rnd() * 5);
  const f2 = 9 + Math.floor(rnd() * 7);
  const wob = 0.12 + rnd() * 0.1;
  for (let ring = 0; ring < rings; ring++) {
    const base = radius * (0.35 + (0.62 * ring) / rings);
    const phase = (ring / rings) * Math.PI;
    let d = "";
    const steps = 220;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const r = base * (1 + wob * Math.sin(f1 * t + phase) * Math.cos(f2 * t * 0.5 - phase));
      const x = radius + r * Math.cos(t);
      const y = radius + r * Math.sin(t);
      d += (i === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
    }
    paths.push(d + "Z");
  }
  return paths;
}
