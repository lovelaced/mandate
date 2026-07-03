import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// dotli serves the app from a CAR archive through a Service Worker virtual
// FS: relative asset paths, hash routing, no absolute-origin assumptions,
// no external fetches at runtime — every byte the app runs is inside the CID.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    fs: {
      // allow importing spec/ (schemas, vectors) from the repo root
      allow: [".."],
    },
  },
  build: {
    target: "es2022",
    // §9.8 size physics: total dist ≤ 16 MiB, warn at 12 (CI enforces)
    chunkSizeWarningLimit: 4096,
  },
});
