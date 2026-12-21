// Stop hook: blocks "done" while typecheck or tests fail (exit 2 sends the error back to Claude).
// Runs only when code has uncommitted changes; Rust tests only when src-tauri/ changed.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8"));
if (input.stop_hook_active) process.exit(0); // already blocked once this turn: don't loop forever

const changed = execSync("git status --porcelain -uall", { encoding: "utf8" })
  .split("\n").map((line) => line.slice(3)).filter(Boolean);
if (!changed.some((f) => /\.(ts|tsx|rs|js|mjs|json)$/.test(f))) process.exit(0);

const checks = [["Typecheck", "npx tsc --noEmit -p ."], ["Tests", "npx vitest run"]];
if (changed.some((f) => f.startsWith("src-tauri/")))
  checks.push(["Rust tests", "cargo test --quiet --manifest-path src-tauri/Cargo.toml"]);

for (const [name, cmd] of checks) {
  try {
    execSync(cmd, { stdio: "pipe", encoding: "utf8" });
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim().split("\n").slice(-30).join("\n");
    console.error(`${name} failed (${cmd}):\n${out}`);
    process.exit(2);
  }
}
