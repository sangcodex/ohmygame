// Temporary: run from the old app's checkout (copied there as e2e-seed.ts). Writes the old app's data the way the
// old app does: projects through its ProjectManager, chats through Pi's SessionManager, settings as its files.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { NATIVE_REASONING_ENTRY } from "./src/daemon/conversations.js";
import { AgentInstructionsStore } from "./src/daemon/agent-instructions.js";
import { ProjectManager } from "./src/daemon/projects.js";
import { WebSearchSettingsStore } from "./src/daemon/web-search-settings.js";

const data = process.env.OHMYGAME_DATA_DIR!;
const pi = process.env.PI_CODING_AGENT_DIR!;
const examples = process.env.EXAMPLES!;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=", "base64");

const manager = new ProjectManager(data);
await manager.load();
const made: Record<string, { workspacePath: string; storagePath?: string }> = {};
for (const name of ["ember-route", "last-bus"]) {
  const project = await manager.create(name, "web-game");
  cpSync(path.join(examples, "web-game", name), project.workspacePath, { recursive: true, filter: (from) => !/[\\/](node_modules|\.git)$/.test(from) });
  made[name] = project;
}
const external = path.join(os.homedir(), "My External Game");
write(path.join(external, "index.html"), "<!doctype html><title>External</title><canvas></canvas>");
made.external = await manager.create("My External Game", "web-game", external);

// Chats in Ember Route: an active Claude Code one with a picture, a plan and a tool, and an archived Pi one.
const ember = made["ember-route"]!;
const sessions = path.join(ember.storagePath ?? path.dirname(ember.workspacePath), "session");
mkdirSync(path.join(sessions, "archived"), { recursive: true });
const active = SessionManager.create(ember.workspacePath, sessions);
active.appendModelChange("claude-code", "claude-sonnet-4-5");
active.appendCustomEntry(NATIVE_REASONING_ENTRY, { version: 1, provider: "claude-code", model: "claude-sonnet-4-5", level: "high" });
active.appendSessionInfo("Boss fight design");
active.appendMessage({ role: "user", content: [{ type: "text", text: "Add a boss at the last station" }, { type: "image", mimeType: "image/png", data: png.toString("base64") }], timestamp: Date.parse("2026-12-01T10:00:00Z") } as never);
active.appendMessage({ role: "assistant", content: [{ type: "toolCall", id: "p1", name: "proposed_plan", arguments: { plan: "## Boss\n- Two phases\n- Ember shield" } }, { type: "toolCall", id: "t1", name: "write", arguments: { path: "src/boss.ts" } }], api: "anthropic-messages", provider: "claude-code", model: "claude-sonnet-4-5", usage, stopReason: "toolUse", timestamp: Date.parse("2026-12-01T10:00:05Z") } as never);
active.appendMessage({ role: "toolResult", toolCallId: "t1", toolName: "write", content: [{ type: "text", text: "Wrote src/boss.ts (40 lines)" }], isError: false, timestamp: Date.parse("2026-12-01T10:00:06Z") } as never);
active.appendMessage({ role: "assistant", content: [{ type: "text", text: "The boss waits at the last station." }], api: "anthropic-messages", provider: "claude-code", model: "claude-sonnet-4-5", usage, stopReason: "stop", timestamp: Date.parse("2026-12-01T10:00:10Z") } as never);
const archived = SessionManager.create(ember.workspacePath, path.join(sessions, "archived"));
archived.appendModelChange("openai", "gpt-5");
archived.appendMessage({ role: "user", content: "An older idea", timestamp: Date.parse("2026-11-01T08:00:00Z") } as never);
archived.appendMessage({ role: "assistant", content: [{ type: "text", text: "Here it is." }], api: "openai-responses", provider: "openai", model: "gpt-5", usage, stopReason: "stop", timestamp: Date.parse("2026-11-01T08:00:15Z") } as never);

// Keys, a custom provider, search, instructions, and two Skills (one whose SKILL.md names none).
write(path.join(pi, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-e2e-openai-0000" }, "custom-7d1c2f4e-5a8b-4c3d-9e2f-1a2b3c4d5e6f": { type: "api_key", key: "sk-e2e-gateway-0000" } }));
write(path.join(pi, "models.json"), JSON.stringify({ providers: { "custom-7d1c2f4e-5a8b-4c3d-9e2f-1a2b3c4d5e6f": { name: "My Gateway", baseUrl: "https://gateway.example.test/v1", api: "openai-completions", models: [{ id: "my-model" }] } } }));
const search = new WebSearchSettingsStore(data);
await search.load();
await search.update({ enabled: true, provider: "exa", fallback: true, exaApiKey: "exa-e2e-0000" });
await new AgentInstructionsStore(data).set("Keep the code small.");
write(path.join(data, "skill-library", "skills", "pixel-guide", "SKILL.md"), "---\nname: pixel-guide\ndescription: Pixel art rules.\n---\n# Pixel guide\n");
write(path.join(data, "skill-library", "skills", "hit-feel", "SKILL.md"), "# Hit feel\nShake, pause, flash.\n");

console.log(JSON.stringify(Object.fromEntries(Object.entries(made).map(([name, project]) => [name, project.workspacePath])), null, 2));
