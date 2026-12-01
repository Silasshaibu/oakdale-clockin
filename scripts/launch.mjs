#!/usr/bin/env node
// Starts the built office dashboard (web/, after `npm run build`).
//   node scripts/launch.mjs                      -> serves it on http://localhost:3000
//   node scripts/launch.mjs --screenshot out.png -> serves it on a spare port, saves a
//                                                   picture with headless Edge/Chrome, exits
// Never opens a visible window, so a check never gets in the way.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "web");
const nextBin = join(web, "node_modules", "next", "dist", "bin", "next");

const args = process.argv.slice(2);
const shotIdx = args.indexOf("--screenshot");
const shot = shotIdx >= 0 ? resolve(args[shotIdx + 1] ?? "screenshot.png") : null;

if (!existsSync(nextBin) || !existsSync(join(web, ".next", "BUILD_ID"))) {
  console.error("The dashboard is not built yet. Run: npm run build");
  process.exit(1);
}

if (!shot) {
  const child = spawn(process.execPath, [nextBin, "start", "-p", process.env.PORT ?? "3000"], { cwd: web, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  await screenshot(shot);
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

function findBrowser() {
  const pf86 = process.env["ProgramFiles(x86)"] ?? "";
  const pf = process.env.ProgramFiles ?? "";
  const local = process.env.LOCALAPPDATA ?? "";
  const candidates = [
    join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    join(local, "Google", "Chrome", "Application", "chrome.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/microsoft-edge",
  ];
  return candidates.find((c) => c && existsSync(c));
}

async function waitUntilUp(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function screenshot(file) {
  const browser = findBrowser();
  if (!browser) {
    console.error("No Edge or Chrome found for the screenshot.");
    process.exit(1);
  }
  const port = await freePort();
  const server = spawn(process.execPath, [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: web, stdio: "ignore" });
  let code = 1;
  const profile = mkdtempSync(join(tmpdir(), "oakdale-shot-"));
  try {
    const base = `http://127.0.0.1:${port}`;
    if (!(await waitUntilUp(`${base}/api/v1/health`, 60_000))) throw new Error("dashboard did not start");
    mkdirSync(dirname(file), { recursive: true });
    const r = spawnSync(
      browser,
      [
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${profile}`,
        "--window-size=1280,900",
        "--virtual-time-budget=3000",
        `--screenshot=${file}`,
        `${base}/`,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
    if (r.error) throw r.error;
    if (!existsSync(file)) throw new Error("browser did not save the picture");
    console.log(`Saved ${file}`);
    code = 0;
  } catch (e) {
    console.error(`Screenshot failed: ${e.message}`);
  } finally {
    server.kill();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // the browser may still hold a lock for a moment
    }
  }
  process.exit(code);
}
