import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR } from "../config.js";
import { run, sleep, which } from "../util.js";

interface Registration { pid: number; port: number; token: string; folders: string[] }

const BRIDGE_DIR = path.join(CONFIG_DIR, "bridge");
const CODE_FALLBACK = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";

/** Talks to the Claude Bot Bridge extension running inside VS Code windows. */
export class VsCodeBridge {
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

  async sendToCopilot(folder: string, prompt: string): Promise<string> {
    const reg = await this.openFolder(folder);
    const health = await this.call<{ chat: boolean; copilot: boolean }>(reg, "/health");
    if (!health.chat) throw new Error("VS Code chat is not available in this window (update VS Code).");
    if (!health.copilot) throw new Error("GitHub Copilot Chat is not installed or not signed in in VS Code.");
    await sleep(1500); // let the window finish restoring before opening chat
    await this.call(reg, "/chat", { query: prompt, mode: "agent" });
    return "Sent to Copilot Chat (agent mode).";
  }

  async showChanges(folder: string): Promise<void> {
    const reg = await this.openFolder(folder);
    await this.call(reg, "/scm");
  }
}
