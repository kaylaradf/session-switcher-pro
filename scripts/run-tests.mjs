import { build } from "esbuild";
import { readdirSync, rmSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const rootDir = path.resolve(path.dirname(__filename), "..");
const unitDir = path.join(rootDir, "tests/unit");
const outDir = path.join(rootDir, ".test-build");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const testFiles = readdirSync(unitDir)
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => path.join(unitDir, f));

if (testFiles.length === 0) {
  console.error("No unit test files found.");
  process.exit(1);
}

await build({
  entryPoints: testFiles,
  outdir: outDir,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  outExtension: { ".js": ".mjs" },
  logLevel: "warning"
});

const builtTests = readdirSync(outDir)
  .filter((f) => f.endsWith(".mjs"))
  .map((f) => path.join(outDir, f));

execSync(`node --test ${builtTests.map((t) => `"${t}"`).join(" ")}`, { stdio: "inherit" });
