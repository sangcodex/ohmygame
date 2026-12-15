// Temporary: with the new app open after the move-over, updates it the way its Update button does (`omg update`, the
// same catalog command) from a folder holding the next release, then checks what a person finds afterwards.
// Args: <feed folder of the next release> <version> <out folder>.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const [feed, version, out] = process.argv.slice(2);
const win = process.platform === "win32";
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const results = [];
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
function screen(name) {
  const file = path.join(out, `${name}.png`);
  if (win) {
    spawnSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`]);
  } else {
    spawnSync("screencapture", ["-x", file]);
  }
}

const localAppData = process.env.LOCALAPPDATA ?? "";
const omg = win ? path.join(localAppData, "OhMyGame", "bin", "omg.exe") : "/Applications/OhMyGame.app/Contents/MacOS/omg";
const call = (args, timeout = 120_000) => {
  const result = spawnSync(omg, [...args, "--json", "--yes"], { encoding: "utf8", timeout });
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { ok: false, error: { message: `${result.stdout}${result.stderr}`.trim() } };
  }
};
const desktops = () => {
  const list = win
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-Process ohmygame-desktop -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }"], { encoding: "utf8" }).stdout
    : spawnSync("pgrep", ["-f", "/Applications/OhMyGame.app/Contents/MacOS/"], { encoding: "utf8" }).stdout;
  const ids = (list ?? "").split(/\s+/).filter(Boolean).map(Number);
  if (win) return ids;
  // Not the engine's omg or node: the window.
  return ids.filter((id) => !/MacOS\/omg\b|Resources\/omg\//.test(spawnSync("ps", ["-o", "command=", "-p", String(id)], { encoding: "utf8" }).stdout));
};
// The shell's version as the person's system knows it (Installed apps, the bundle's Info.plist).
const shellVersion = () =>
  win
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -eq 'OhMyGame' } | ForEach-Object { $_.DisplayVersion }"], { encoding: "utf8" }).stdout.trim()
    : ["CFBundleShortVersionString", "CFBundleVersion"].map((key) => spawnSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, "/Applications/OhMyGame.app/Contents/Info.plist"], { encoding: "utf8" }).stdout.trim()).join(" / ");

const projectsBefore = (call(["project", "list"]).result?.data?.projects ?? []).map((project) => project.root).sort();
const before = desktops();
log("desktop before:", before.join(", "), "shell", shellVersion(), "projects", projectsBefore.length);
check("the new app is open before the update", before.length > 0);

check("update.url points at the next release", call(["config", "set", "update.url", feed]).ok);
const offered = call(["update", "--check"]);
check(`omg ${version} is offered`, offered.result?.data?.available === true && offered.result?.data?.latest === version, JSON.stringify(offered));
screen("update-offered");
// What runs, and what the page is connected to, around the update: the evidence when the app doesn't come back.
const trace = path.join(out, "update-trace.txt");
const snapshot = (label) => {
  const endpoint = (() => {
    try {
      return readFileSync(path.join(os.homedir(), ".ohmygame", "run", "endpoint.json"), "utf8").trim();
    } catch {
      return "no endpoint.json";
    }
  })();
  const port = /:(\d+)/.exec(endpoint)?.[1];
  const processes = win
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'ohmygame|setup|omg|node|powershell|msedgewebview2' } | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CommandLine }"], { encoding: "utf8" }).stdout
    : spawnSync("sh", ["-c", "ps -axo pid,ppid,lstart,command | grep -i -e ohmygame -e omg -e WebKit | grep -v grep"], { encoding: "utf8" }).stdout;
  const connections = port ? (win ? spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(`:${port}`)).join("\n") : spawnSync("sh", ["-c", `lsof -nP -iTCP:${port} || true`], { encoding: "utf8" }).stdout) : "";
  appendFileSync(trace, `\n===== ${new Date().toISOString()} ${label}\nendpoint: ${endpoint}\n--- processes\n${processes}\n--- connections to ${port}\n${connections}\n`);
};
snapshot("before the update");
// Windows: what starts and stops while the installer runs.
const sampler = win
  ? spawn("powershell.exe", ["-NoProfile", "-Command", `$end = (Get-Date).AddSeconds(240); $seen = @{}; while ((Get-Date) -lt $end) { Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'ohmygame|setup|omg|powershell' } | ForEach-Object { if (-not $seen.ContainsKey($_.ProcessId)) { $seen[$_.ProcessId] = 1; Add-Content -LiteralPath '${path.join(out, "update-processes.txt")}' ((Get-Date -Format HH:mm:ss.fff) + ' start ' + $_.ProcessId + ' parent ' + $_.ParentProcessId + ' ' + $_.CommandLine) } }; foreach ($id in @($seen.Keys)) { if ($seen[$id] -eq 1 -and -not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { $seen[$id] = 0; Add-Content -LiteralPath '${path.join(out, "update-processes.txt")}' ((Get-Date -Format HH:mm:ss.fff) + ' exit ' + $id) } }; Start-Sleep -Milliseconds 300 }`], { stdio: "ignore", detached: true })
  : undefined;
sampler?.unref();
const started = Date.now();
const updated = call(["update"], 15 * 60_000);
writeFileSync(path.join(out, "update.json"), JSON.stringify(updated, null, 2));
check("omg update answered", updated.ok && updated.result?.data?.updated === true, JSON.stringify(updated));

// --no-start: an engine this check started would hide one the update failed to start again.
const engineVersion = () => call(["status", "--no-start"]).result?.data?.engineVersion;
check(`the engine runs ${version}`, await until("the new engine", () => engineVersion() === version, 300_000), engineVersion());
const cli = spawnSync(omg, ["--version"], { encoding: "utf8" }).stdout.trim();
check(`omg is ${version}`, cli.includes(version), cli);
const shellMatches = (reported, expected) => {
  if (reported.includes(expected)) return true;
  if (win) return false;
  // macOS Info.plist encodes 0.0.0-beta.N as CFBundleVersion 0.0.<N*1000>.
  const beta = /^0\.0\.0-beta\.(\d+)$/.exec(expected);
  return beta ? reported.includes(`0.0.${Number(beta[1]) * 1000}`) : false;
};

check(`the desktop app on disk is ${version}`, await until("the new shell", () => shellMatches(shellVersion(), version), 300_000), shellVersion());
const after = await until("the app to open again", () => {
  const now = desktops();
  return now.length && now.every((id) => !before.includes(id)) ? now : undefined;
}, 300_000);
check("the app opened again by itself", after, `before ${before.join(", ")}, now ${desktops().join(", ")}`);
log(`update took ${Math.round((Date.now() - started) / 1000)}s`);
snapshot("after the update");
await sleep(15_000);
screen("updated-app");

const projectsAfter = (call(["project", "list"]).result?.data?.projects ?? []).map((project) => project.root).sort();
check("the games are all still there", JSON.stringify(projectsAfter) === JSON.stringify(projectsBefore), `${projectsBefore.join(", ")} → ${projectsAfter.join(", ")}`);
check("the keys are still there", /openai\s+set/.test(call(["provider", "list"]).result?.text ?? ""));
if (win) {
  const keys = spawnSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", "OhMyGame", "/d"], { encoding: "utf8" }).stdout;
  writeFileSync(path.join(out, "uninstall-keys-after-update.txt"), keys);
  check("Installed apps shows one OhMyGame", (keys.match(/DisplayName\s+REG_SZ\s+OhMyGame/g) ?? []).length === 1, keys);
} else {
  check("no update leftovers beside the app", !existsSync("/Applications/OhMyGame.app.old") && !spawnSync("ls", ["/Applications"], { encoding: "utf8" }).stdout.includes(".update"), spawnSync("ls", ["-a", "/Applications"], { encoding: "utf8" }).stdout);
}
if (win) {
  // The installer's PREINSTALL hook (apps/desktop/nsis/hooks.nsh) tells whether the window was open (exit 2) so that
  // POSTINSTALL opens it again: run its PowerShell exactly as nsExec does, with the window open.
  const app = path.join(localAppData, "OhMyGame", "ohmygame-desktop.exe");
  if (!desktops().length) spawn(app, [], { detached: true, stdio: "ignore" }).unref();
  await until("the window for the hook check", () => desktops().length > 0, 60_000);
  await sleep(10_000);
  const hooks = readFileSync(path.join("apps", "desktop", "nsis", "hooks.nsh"), "utf8");
  const line = hooks.split("\n").find((each) => each.includes("nsExec::Exec 'powershell.exe") && each.includes("OMG_DESKTOP_EXE"));
  const commandLine = line ? line.slice(line.indexOf("'") + 1, line.lastIndexOf("'")).replaceAll("$$", "$") : "";
  const [file, ...rest] = commandLine.split(" ");
  const hook = spawnSync(file, [rest.join(" ")], { windowsVerbatimArguments: true, encoding: "utf8", timeout: 60_000, env: { ...process.env, OMG_SETUP_DIR: path.join(localAppData, "OhMyGame"), OMG_DESKTOP_EXE: "ohmygame-desktop.exe" } });
  appendFileSync(trace, `\n===== hook check\n${commandLine}\nexit ${hook.status}\nstdout ${hook.stdout}\nstderr ${hook.stderr}\n`);
  check("the installer hook sees the open window (exit 2)", hook.status === 2, `exit ${hook.status} ${hook.stderr.slice(0, 500)}`);
}
const home = call(["status"]).result?.data?.home ?? path.join(os.homedir(), ".ohmygame");
if (existsSync(path.join(home, "logs"))) log("logs in", path.join(home, "logs"));

const previous = existsSync(path.join(out, "results.json")) ? JSON.parse(readFileSync(path.join(out, "results.json"), "utf8")) : [];
writeFileSync(path.join(out, "results.json"), JSON.stringify([...previous, ...results.map((result) => ({ ...result, name: `update: ${result.name}` }))], null, 2));
const failed = results.filter((result) => !result.ok);
log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
