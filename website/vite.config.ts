import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "./", // works in any folder; `build:lrhcs` sets the one on lrhcs.ch
  // The scene code and terrain come from the app (../src): use this folder's copy of three for both.
  resolve: { alias: { three: fileURLToPath(new URL("./node_modules/three", import.meta.url)) } },
  server: { port: 1430, strictPort: true, fs: { allow: [".."] } },
  build: { assetsInlineLimit: 0, chunkSizeWarningLimit: 700 },
});
