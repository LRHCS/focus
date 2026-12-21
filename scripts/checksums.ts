// Writes SHA256SUMS.txt next to the installer, for the release (`npm run release`).
// The app's update check (src-tauri/src/update.rs) only runs an installer whose
// SHA-256 matches its line here. Upload both files to the GitHub release.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const dir = "src-tauri/target/release/bundle/msi";
const name = `Focus_${version}_x64_en-US.msi`;
const hash = createHash("sha256").update(readFileSync(`${dir}/${name}`)).digest("hex");
writeFileSync(`${dir}/SHA256SUMS.txt`, `${hash}  ${name}\n`);
console.log(`${dir}/SHA256SUMS.txt: ${hash}  ${name}`);
