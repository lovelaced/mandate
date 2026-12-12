/**
 * Builds Mandate's chat worker (src/worker/main.ts) into dist-worker/worker.js.
 *
 * Two things the app requires:
 * - The app reads worker JS as Latin-1, so the bundle must be pure ASCII:
 *   minified (comments carry em dashes) with an ASCII charset, then checked.
 * - Build 1100 of the Polkadot app expects a room's icon as Option<ImageSource>
 *   and a two-field room config, while @parity/truapi 0.33.0 sends a string
 *   icon and three fields, which the app rejects as a malformed frame. Until a
 *   published SDK matches the app, this build swaps that one codec. If the SDK
 *   changes, the swap fails loudly instead of shipping a stale patch.
 */
import { build } from "esbuild";
import { readFileSync, mkdirSync } from "node:fs";

const OLD = "export const HostChatCreateRoomRequest = S.lazy(() => S.Struct({ roomIdSource: S.str, name: S.str, icon: S.str, config: ChatRoomConfig }));";
const NEW = "export const HostChatCreateRoomRequest = S.lazy(() => S.Struct({ roomIdSource: S.str, name: S.str, icon: S.Option(S.str), config: S.Struct({ productSource: S.bool, reactionDetails: S.bool }) }));";

const roomCodec = {
  name: "room-codec-for-app-build-1100",
  setup(b) {
    b.onLoad({ filter: /@parity[\\/]truapi[\\/]dist[\\/]generated[\\/]types\.js$/ }, (args) => {
      const src = readFileSync(args.path, "utf8");
      if (!src.includes(OLD)) throw new Error("@parity/truapi changed its room codec: check whether the patch in scripts/build-worker.mjs is still needed");
      return { contents: src.replace(OLD, NEW), loader: "js" };
    });
  },
};

mkdirSync("dist-worker", { recursive: true });
await build({
  entryPoints: ["src/worker/main.ts"],
  bundle: true,
  outfile: "dist-worker/worker.js",
  format: "esm",
  target: "es2022",
  platform: "browser",
  minify: true,
  charset: "ascii",
  legalComments: "none",
  define: { "import.meta.env": JSON.stringify({ DEV: false }) },
  plugins: [roomCodec],
  logLevel: "warning",
});

const out = readFileSync("dist-worker/worker.js", "latin1");
const bad = [...out].findIndex((ch) => ch.charCodeAt(0) > 0x7f);
if (bad !== -1) {
  console.error(`dist-worker/worker.js has a non-ASCII character near: ${out.slice(Math.max(0, bad - 40), bad + 40)}`);
  process.exit(1);
}
console.log(`dist-worker/worker.js: ${(out.length / 1024).toFixed(0)} KB, ASCII only`);
