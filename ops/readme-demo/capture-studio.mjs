#!/usr/bin/env node
/**
 * Captures the studio's Audit page showing the record the demo run left in
 * studio/public/record/, once in the light theme and once in the dark one.
 * Run it through record.sh, which starts the studio dev server first.
 *
 * Needs: Node 22+, Google Chrome (or CHROME=/path/to/a/chromium/binary).
 * It drives Chrome headless over the DevTools protocol with a throwaway
 * profile, so your own browser profile is never opened. No npm packages.
 *
 *   node ops/readme-demo/capture-studio.mjs <studio-url> <out-dir>
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [studio = "http://localhost:5183/", outDir = "assets/screenshots"] = process.argv.slice(2);
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const url = `${studio}#/audit?src=record/receipts.jsonl&manifest=record/manifest.json`;
const WIDTH = 1040; // CSS px; captured at 2x

const profile = mkdtempSync(join(tmpdir(), "mandate-capture-"));
const proc = spawn(chrome, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function devtoolsPort() {
  const f = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100; i++) {
    if (existsSync(f)) return readFileSync(f, "utf8").split("\n")[0];
    await sleep(100);
  }
  throw new Error("Chrome did not start");
}

try {
  const port = await devtoolsPort();
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  };
  const cdp = (method, params = {}) =>
    new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) =>
    (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;

  await cdp("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 2400, deviceScaleFactor: 2, mobile: false });

  for (const theme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: "reduce" },
    ] });
    await cdp("Page.navigate", { url: "about:blank" });
    await cdp("Page.navigate", { url });
    // wait until the record has loaded and every receipt has been re-checked in the page
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      await sleep(150);
      ready = await evaluate(`!!document.querySelector(".board .totals") && document.fonts.status === "loaded"`);
    }
    if (!ready) throw new Error("the Audit page never finished loading the record: is the studio running, and is there a record in studio/public/record/?");
    // open the evidence drawer of the first payment, as a visitor would
    await evaluate(`document.querySelector(".board details.evidence summary").click()`);
    await sleep(400);
    // frame the board together with the one-line verdict the page prints above it
    const box = await evaluate(`(() => {
      const board = document.querySelector(".board");
      const b = board.getBoundingClientRect();
      const verdict = board.previousElementSibling?.getBoundingClientRect() ?? b;
      const top = Math.min(b.top, verdict.top);
      return { x: b.left, y: top + scrollY, width: b.width, height: b.bottom - top };
    })()`);
    const pad = 28, padTop = 12; // the file pickers sit just above the verdict line
    const shot = await cdp("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: true,
      clip: { x: box.x - pad, y: box.y - padTop, width: box.width + pad * 2, height: box.height + padTop + pad, scale: 1 },
    });
    const out = join(outDir, `audit-record-${theme}.png`);
    writeFileSync(out, Buffer.from(shot.data, "base64"));
    console.log(`wrote ${out}`);
  }
  ws.close();
} finally {
  proc.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
