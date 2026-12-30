import { execFile } from "node:child_process";
import os from "node:os";
import crypto from "node:crypto";

export const expandHome = (p: string) => p.replace(/^~(?=\/|$)/, os.homedir());
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const newId = () => crypto.randomUUID();

// GUI apps launched from Finder get a minimal PATH; add the usual tool locations.
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin", `${os.homedir()}/.local/bin`, "/Applications/Visual Studio Code.app/Contents/Resources/app/bin"];
process.env.PATH = [...new Set([...(process.env.PATH ?? "").split(":"), ...EXTRA_PATH])].filter(Boolean).join(":");

export interface RunResult { stdout: string; stderr: string; code: number }

/** Run a program without a shell (arguments are never interpreted by a shell). */
export function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 60_000, maxBuffer: 32 * 1024 * 1024, env: opts.env ?? process.env },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? ((err as unknown as { code: number }).code) : 1) : 0;
        resolve({ stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")), code });
      },
    );
    if (opts.input !== undefined) {
      child.stdin?.end(opts.input);
    }
  });
}

export async function which(cmd: string): Promise<string | null> {
  const r = await run("/usr/bin/which", [cmd], { timeoutMs: 5000 });
  return r.code === 0 ? r.stdout.trim() : null;
}

export function truncate(s: string, max = 20_000): string {
  return s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} chars]` : s;
}

/** Local date as YYYY-MM-DD (not UTC). */
export function localDate(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
