import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Builds a standalone executable: dist-exe/luminous.exe
// and installs it to ~/.local/bin (the PATH entry the shell resolves `luminous` to).
//
// ink statically imports the optional peer dep react-devtools-core, which the
// bundler cannot resolve unless the package exists on disk. A no-op stub is
// copied into node_modules before bundling (a plain install would wipe it).

const root = path.resolve(import.meta.dirname, "..");
const stubDir = path.join(root, "stubs", "react-devtools-core");
const target = path.join(root, "node_modules", "react-devtools-core");

fs.mkdirSync(stubDir, { recursive: true });
const pkg = { name: "react-devtools-core", version: "0.0.0", type: "module", main: "index.js" };
fs.writeFileSync(path.join(stubDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
fs.writeFileSync(path.join(stubDir, "index.js"), "export default { initialize() {}, connectToDevTools() {} };\n");

fs.mkdirSync(target, { recursive: true });
for (const f of fs.readdirSync(stubDir)) fs.copyFileSync(path.join(stubDir, f), path.join(target, f));

const out = path.join(root, "dist-exe", process.platform === "win32" ? "luminous.exe" : "luminous");
const args = ["build", "--compile", "--windows-title", "luminous", "--windows-version", "0.1.0.0", "src/cli.tsx", "--outfile", out];

// `bun` on Windows is often a PATH shim (.cmd), which spawnSync cannot exec
// directly, so allow the shell to resolve it.
const res = spawnSync("bun", args, { cwd: root, stdio: "inherit", shell: true });
if (res.error) {
  console.error(`build:exe failed: ${res.error.message}\nIs bun installed? https://bun.io`);
  process.exit(1);
}
if (res.status !== 0) process.exit(res.status ?? 1);

// Install to ~/.local/bin so the freshly built binary is the one PATH resolves.
const binDir = path.join(os.homedir(), ".local", "bin");
try {
  fs.mkdirSync(binDir, { recursive: true });
  const installed = path.join(binDir, path.basename(out));
  fs.copyFileSync(out, installed);
  console.log(`installed: ${installed}`);
} catch (err) {
  console.error(`build ok, but install to ${binDir} failed: ${err.message}`);
  process.exit(1);
}
