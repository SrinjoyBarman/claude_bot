import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG_DIR } from "../config.js";
import { run, sleep, which } from "../util.js";
import type { CopilotBridge, CopilotOutcome } from "./copilotRun.js";

interface Registration { pid: number; port: number; token: string; folders: string[] }

const BRIDGE_DIR = path.join(CONFIG_DIR, "bridge");
const STATE_DB = path.join(os.homedir(), "Library/Application Support/Code/User/globalStorage/state.vscdb");
const COPILOT_MAX_MS = 90 * 60_000;
const RELOAD = "This VS Code window is running an older bridge. In VS Code press ⌘⇧P, choose \"Reload Window\", then try again.";
const CODE_FALLBACK = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";

/** Talks to the Claude Bot Bridge extension running inside VS Code windows. */
export class VsCodeBridge implements CopilotBridge {
  private picked: { model: string; previous: string; at: number } | null = null;

  private registrations(): Registration[] {
    if (!fs.existsSync(BRIDGE_DIR)) return [];
    const out: Registration[] = [];
    for (const f of fs.readdirSync(BRIDGE_DIR)) {
      try {
        const r = JSON.parse(fs.readFileSync(path.join(BRIDGE_DIR, f), "utf8")) as Registration;
        process.kill(r.pid, 0); // throws if the window's extension host is gone
        out.push(r);
      } catch {
        fs.rmSync(path.join(BRIDGE_DIR, f), { force: true });
      }
    }
    return out;
  }

  private async call<T>(reg: Registration, route: string, payload: unknown = {}): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${reg.port}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-bridge-token": reg.token },
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(json.error ?? `bridge ${route} failed (${res.status})`);
    return json;
  }

  async codeCli(): Promise<string> {
    return (await which("code")) ?? CODE_FALLBACK;
  }

  status(): { ok: boolean; detail: string } {
    const n = this.registrations().length;
    return n ? { ok: true, detail: `${n} VS Code window(s) connected` } : { ok: false, detail: "no VS Code window with the bridge extension (run npm run setup, then open VS Code)" };
  }

  /** Open a folder in VS Code and wait until that window's bridge registers. */
  async openFolder(folder: string, timeoutMs = 30_000): Promise<Registration> {
    const target = path.resolve(folder);
    const find = () => this.registrations().find((r) => r.folders.some((f) => path.resolve(f) === target));
    const existing = find();
    const cli = await this.codeCli();
    await run(cli, existing ? ["-r", target] : ["-n", target]);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const reg = find();
      if (reg) return reg;
      await sleep(500);
    }
    throw new Error("VS Code opened but the Claude Bot Bridge extension did not respond. Is it installed (npm run setup)?");
  }

  /** Start a prompt in a new Copilot "Local" chat with "Allow all"; the first of `models` the plan offers is used. */
  async startCopilot(folder: string, prompt: string, models: string[]): Promise<{ id: string; model: string | null }> {
    const reg = await this.openFolder(folder);
    const health = await this.call<{ version?: string; chat: boolean; copilot: boolean }>(reg, "/health");
    if (!health.version) throw new Error(RELOAD); // never fall back to a chat that stops to ask
    if (!health.chat) throw new Error("VS Code chat is not available in this window (update VS Code).");
    if (!health.copilot) throw new Error("GitHub Copilot Chat is not installed or not signed in in VS Code.");
    await sleep(1500); // let the window finish restoring before opening chat
    const previous = await this.userModel();
    const res = await this.call<{ id: string; model: string | null }>(reg, "/chat", { query: prompt, track: true, allowAll: true, models, restoreModel: previous });
    if (previous && models[0]) this.picked = { model: models[0], previous, at: Date.now() };
    return res;
  }

  /** The model the user last chose for Local chats, so it can be put back after we pick one. */
  private async userModel(): Promise<string | undefined> {
    const r = await run("/usr/bin/sqlite3", ["-readonly", STATE_DB, "select value from ItemTable where key='chat.currentLanguageModel.panel'"], { timeoutMs: 5000 });
    const id = r.code === 0 && r.stdout.trim().startsWith("copilot/") ? r.stdout.trim().slice("copilot/".length) : undefined;
    // VS Code saves this with a delay: straight after a hand-off it can still show the model we picked.
    return this.picked && id === this.picked.model && Date.now() - this.picked.at < 120_000 ? this.picked.previous : id;
  }

  /** Wait until Copilot has finished, failed, or is waiting for the user. */
  async waitForCopilot(folder: string, id: string, signal: AbortSignal): Promise<CopilotOutcome> {
    const target = path.resolve(folder);
    const deadline = Date.now() + COPILOT_MAX_MS;
    while (Date.now() < deadline) {
      await sleep(3000);
      signal.throwIfAborted();
      const reg = this.registrations().find((r) => r.folders.some((f) => path.resolve(f) === target));
      if (!reg) return { status: "error", detail: "the VS Code window was closed" };
      let s: { status: CopilotOutcome["status"] | "running"; detail: string };
      try {
        s = await this.call(reg, "/chat/status", { id });
      } catch (e) {
        return { status: "error", detail: (e as Error).message };
      }
      if (s.status !== "running") return { status: s.status, detail: s.detail };
    }
    return { status: "error", detail: "it was still working after 90 minutes" };
  }

  async cancelCopilot(folder: string): Promise<void> {
    await this.call(await this.openFolder(folder), "/chat/cancel");
  }

  async showChanges(folder: string): Promise<void> {
    const reg = await this.openFolder(folder);
    await this.call(reg, "/scm");
  }
}
