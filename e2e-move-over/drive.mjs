// Temporary: drives the installed old app (5.15) through its move-over against a local copy of the new release, then
// checks what a person would find afterwards. Args: <old app executable> <feed folder> <out folder>.
import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const [executable, feed, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const win = process.platform === "win32";
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const results = [];
// Playwright's connection drops when the old app quits on its own; that is expected.
process.on("unhandledRejection", (cause) => log("ignored:", String(cause).split("\n")[0]));
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 2000) });
  log(ok ? "PASS" : "FAIL", name, ok ? "" : detail);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, test, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await test();
    if (value) return value;
    await sleep(2000);
  }
  log("timed out waiting for", what);
  return undefined;
}

// The new release, served the way the mirror serves it.
const server = http.createServer((request, response) => {
  const file = path.join(feed, decodeURIComponent(new URL(request.url, "http://x").pathname));
  if (!file.startsWith(path.resolve(feed)) || !existsSync(file) || statSync(file).isDirectory()) {
    response.writeHead(404).end();
    return;
  }
  log("feed:", request.method, path.basename(file));
  response.writeHead(200, { "content-length": statSync(file).size });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(8765, "127.0.0.1", resolve));

// Shell snapshot of the whole screen, for what Playwright can't see (the new app's window).
function screen(name) {
  const file = path.join(out, `${name}.png`);
  if (win) {
    spawnSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`]);
  } else {
    spawnSync("screencapture", ["-x", file]);
  }
}

const require = createRequire(path.resolve("packages/engine/package.json"));
const { _electron } = require("playwright-core");
const started = Date.now();
const app = await _electron.launch({
  executablePath: executable,
  env: { ...process.env, OMG_DOWNLOAD_URL: "http://127.0.0.1:8765" },
  timeout: 180_000,
});
const legacyPid = app.process().pid;
let closed = false;
app.process().on("exit", () => (closed = true));
app.process().stdout?.on("data", (chunk) => process.stdout.write(`[old] ${chunk}`));
app.process().stderr?.on("data", (chunk) => process.stdout.write(`[old] ${chunk}`));
const page = await app.firstWindow();
let shot = 0;
let last = "";
let clicked = false;
const failures = [];
while (!closed && Date.now() - started < 25 * 60_000) {
  const text = await page
    .evaluate(() => {
      const value = (selector) => document.querySelector(selector)?.textContent?.trim() ?? "";
      return {
        title: value("#move-over-title"),
        caption: value(".move-over-caption"),
        left: [...document.querySelectorAll(".move-over-left li")].map((item) => item.textContent?.trim()),
        actions: [...document.querySelectorAll(".move-over-actions button")].map((button) => button.textContent?.trim()),
      };
    })
    .catch(() => undefined);
  if (text) {
    const now = `${text.title} | ${text.caption.replace(/\d+%/, "N%")}`;
    if (now !== last) {
      last = now;
      log("screen:", text.title, "|", text.caption);
      await page.screenshot({ path: path.join(out, `old-${String(shot++).padStart(2, "0")}.png`) }).catch(() => {});
    }
    if (text.left.length) failures.splice(0, failures.length, ...text.left);
    // Left behind items or an archive stop the automatic open: open by hand as a person would.
    if (!clicked && text.actions.length) {
      log("paused with", text.left.length, "items left behind:", text.left.join(" / "), "actions:", text.actions.join(", "));
      clicked = true;
      await page.locator(".move-over-actions button").last().click().catch(() => {});
    }
  }
  await sleep(1000);
}
const legacySeconds = Math.round((Date.now() - started) / 1000);
check("old app quit by itself after the move-over", closed, `still running after ${legacySeconds}s`);
check("nothing was left behind", failures.length === 0, failures.join("\n"));
log(`old app ran ${legacySeconds}s`);

// What a person finds afterwards.
const localAppData = process.env.LOCALAPPDATA ?? "";
const newApp = win ? path.join(localAppData, "OhMyGame", "ohmygame-desktop.exe") : "/Applications/OhMyGame.app";
const omg = win ? path.join(localAppData, "OhMyGame", "bin", "omg.exe") : "/Applications/OhMyGame.app/Contents/MacOS/omg";
const running = () => {
  const list = win
    ? spawnSync("tasklist", ["/FI", "IMAGENAME eq ohmygame-desktop.exe", "/NH"], { encoding: "utf8" }).stdout
    : spawnSync("pgrep", ["-fl", "/Applications/OhMyGame.app/Contents/MacOS/"], { encoding: "utf8" }).stdout;
  // The desktop window, not an engine `omg` the move-over left.
  return (list ?? "").split("\n").some((line) => (win ? /ohmygame-desktop/i.test(line) : /MacOS\/(?!omg\b)/.test(line)));
};
check("the new app is running", await until("the new app", running, 180_000));
await sleep(15_000);
screen("new-app");

if (win) {
  const oldDir = path.dirname(executable);
  check("the old app is uninstalled", await until("the uninstall", () => !existsSync(oldDir), 180_000), oldDir);
  const shortcut = (file) => (existsSync(file) ? spawnSync("powershell.exe", ["-NoProfile", "-Command", `(New-Object -ComObject WScript.Shell).CreateShortcut('${file}').TargetPath`], { encoding: "utf8" }).stdout.trim() : "missing");
  const startMenu = shortcut(path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "OhMyGame.lnk"));
  const desktop = shortcut(path.join(os.homedir(), "Desktop", "OhMyGame.lnk"));
  check("Start menu OhMyGame opens the new app", startMenu.toLowerCase() === newApp.toLowerCase(), startMenu);
  check("desktop OhMyGame opens the new app", desktop.toLowerCase() === newApp.toLowerCase(), desktop);
  const uninstallKeys = spawnSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", "OhMyGame", "/d"], { encoding: "utf8" }).stdout;
  writeFileSync(path.join(out, "uninstall-keys.txt"), uninstallKeys);
  check("only the new app is in Installed apps", !/Uninstall OhMyGame\.exe/i.test(uninstallKeys) && /ohmygame-desktop|uninstall\.exe/i.test(uninstallKeys), uninstallKeys);
} else {
  check("/Applications/OhMyGame.app is the new app", existsSync(path.join(newApp, "Contents", "MacOS", "omg")) && !existsSync(path.join(newApp, "Contents", "Frameworks", "Electron Framework.framework")));
  check("no old copy is left beside it", !readdirSync("/Applications").some((name) => name.startsWith("OhMyGame.app.v5-old")), readdirSync("/Applications").join(", "));
  check("the staging folder is gone", !readdirSync(os.tmpdir()).some((name) => name.startsWith("ohmygame-upgrade-")), readdirSync(os.tmpdir()).join(", "));
  const link = path.join(os.homedir(), ".local", "bin", "omg");
  const target = existsSync(link) && lstatSync(link).isSymbolicLink() ? readlinkSync(link) : "missing";
  check("omg in ~/.local/bin is the new app's", target === `${newApp}/Contents/MacOS/omg`, target);
}
check("the old app's data folder stays", existsSync(process.env.OHMYGAME_DATA_DIR));
const guideFile = path.join(os.homedir(), "Games", "OhMyGame-v5-migration-guide.md");
const guideText = existsSync(guideFile) ? readFileSync(guideFile, "utf8") : "";
check("migration guide md is written without secrets", Boolean(guideText) && guideText.includes("ember-route") && !guideText.includes("sk-e2e-"), guideFile);

// The new app reads everything back.
const call = (args, cwd) => {
  const result = spawnSync(omg, [...args, "--json", "--yes"], { cwd, encoding: "utf8", timeout: 120_000 });
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { ok: false, error: { message: `${result.stdout}${result.stderr}`.trim() } };
  }
};
const projects = call(["project", "list"]).result?.data?.projects ?? [];
writeFileSync(path.join(out, "projects.json"), JSON.stringify(projects, null, 2));
const titles = projects.map((project) => project.title).sort();
check("all three projects are there", ["My External Game", "ember-route", "last-bus"].every((title) => titles.includes(title)), titles.join(", "));
for (const project of projects) {
  const canvas = call(["canvas", "read"], project.root);
  check(`${project.title}: canvas reads`, canvas.ok || project.title === "My External Game", canvas.error?.message);
}
const ember = projects.find((project) => project.title === "ember-route");
if (ember) {
  const chats = call(["chat", "list"], ember.root).result?.data?.chats ?? [];
  check("ember-route: the chat is there", chats.some((chat) => chat.title === "Boss fight design"), JSON.stringify(chats));
  const shown = call(["chat", "show", "--chat", chats[0]?.id ?? "none"], ember.root);
  check("ember-route: the chat shows its messages", /The boss waits at the last station/.test(shown.result?.text ?? ""), shown.result?.text ?? shown.error?.message);
  check("ember-route: the design document is a file", existsSync(path.join(ember.root, "docs")) && readdirSync(path.join(ember.root, "docs")).length > 0);
}
const providers = call(["provider", "list"]);
check("OpenAI key and My Gateway are there", /openai\s+set/.test(providers.result?.text ?? "") && /My Gateway/.test(providers.result?.text ?? ""), providers.result?.text);
const skills = (call(["skill", "list"]).result?.data?.skills ?? []).map((skill) => skill.name);
check("both Skills are there, by their folder names", skills.includes("pixel-guide") && skills.includes("hit-feel"), `pixel-guide ${skills.includes("pixel-guide")}, hit-feel ${skills.includes("hit-feel")}: ${skills.join(", ")}`);
check("agent instructions came along", call(["config", "get", "chat.instructions"]).result?.data?.value === "Keep the code small.");
check("the Exa key came along", call(["search-key"]).result?.data?.keys?.exa === true);
const home = call(["status"]).result?.data?.home ?? path.join(os.homedir(), ".ohmygame");
const ui = existsSync(path.join(home, "ui.json")) ? JSON.parse(readFileSync(path.join(home, "ui.json"), "utf8")) : {};
check("first-run setup is skipped", ui.values?.["omg.onboarding"] === "done", JSON.stringify(ui));
screen("new-app-later");

writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
server.close();
const failed = results.filter((result) => !result.ok);
log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
