import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const manifest = JSON.parse(readFileSync(path.join(__dirname, "manifest.json"), "utf-8"));
const version = manifest.version || "2.2.0";

const distDir = path.join(__dirname, "dist");
const zipName = `session-switcher-v${version}-chrome.zip`;
const localZip = path.join(__dirname, zipName);
const rootZip = path.join("/home/antigravity", zipName);

rmSync(distDir, { recursive: true, force: true });
mkdirSync(path.join(distDir, "background"), { recursive: true });
mkdirSync(path.join(distDir, "content"), { recursive: true });
mkdirSync(path.join(distDir, "pages"), { recursive: true });
mkdirSync(path.join(distDir, "ui"), { recursive: true });
mkdirSync(path.join(distDir, "sidepanel"), { recursive: true });
mkdirSync(path.join(distDir, "popup"), { recursive: true });
mkdirSync(path.join(distDir, "assets"), { recursive: true });

await Promise.all([
  build({
    entryPoints: [path.join(__dirname, "src/background/index.ts")],
    outfile: path.join(distDir, "background/index.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome119",
    sourcemap: false,
    logLevel: "info"
  }),
  build({
    entryPoints: [path.join(__dirname, "src/content/restore-gate.ts")],
    outfile: path.join(distDir, "content/restore-gate.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome119",
    sourcemap: false,
    logLevel: "info"
  }),
  build({
    entryPoints: [path.join(__dirname, "src/pages/switching.ts")],
    outfile: path.join(distDir, "pages/switching.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome119",
    sourcemap: false,
    logLevel: "info"
  }),
  build({
    entryPoints: [path.join(__dirname, "src/ui/index.ts")],
    outfile: path.join(distDir, "ui/index.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome119",
    sourcemap: false,
    logLevel: "info"
  })
]);

cpSync(path.join(__dirname, "manifest.json"), path.join(distDir, "manifest.json"));
cpSync(path.join(__dirname, "assets"), path.join(distDir, "assets"), { recursive: true });
cpSync(path.join(__dirname, "src/ui/style.css"), path.join(distDir, "ui/style.css"));
cpSync(path.join(__dirname, "src/pages/switching.html"), path.join(distDir, "pages/switching.html"));

const htmlTemplate = readFileSync(path.join(__dirname, "src/ui/app.html"), "utf-8");
writeFileSync(
  path.join(distDir, "sidepanel/index.html"),
  htmlTemplate.replace(/\{\{SURFACE\}\}/g, "sidepanel"),
  "utf-8"
);
writeFileSync(
  path.join(distDir, "popup/index.html"),
  htmlTemplate.replace(/\{\{SURFACE\}\}/g, "popup"),
  "utf-8"
);

// Clean older generated zips inside project dir
for (const f of readdirSync(__dirname)) {
  if (/^session-switcher-v.*-chrome\.zip$/.test(f)) {
    rmSync(path.join(__dirname, f), { force: true });
  }
}

execSync(`zip -r -q "${localZip}" .`, { cwd: distDir });
if (existsSync("/home/antigravity")) {
  cpSync(localZip, rootZip);
}

console.log(`Built v${version} extension in ${distDir}`);
console.log(`Packaged ${localZip}`);
