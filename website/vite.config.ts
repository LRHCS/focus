import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "./", // works at user.github.io/focus and at an address of its own
  // The scene code and terrain come from the app (../src): use this folder's copy of three for both.
  resolve: { alias: { three: fileURLToPath(new URL("./node_modules/three", import.meta.url)) } },
  server: { port: 1430, strictPort: true, fs: { allow: [".."] } },
  build: { assetsInlineLimit: 0, chunkSizeWarningLimit: 700 },
});
