import { spawn } from "node:child_process";
import { run as runProgram, type RunResult } from "../util.js";

type Run = (cmd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<RunResult>;

const PLAYERS = ["Spotify", "Music"] as const;
type Player = (typeof PLAYERS)[number];
const pauseScript = (p: Player) => `tell application "${p}"\nif player state is playing then\npause\nreturn "paused"\nend if\nend tell`;
const resumeScript = (p: Player) => `tell application "${p}" to if player state is paused then play`;

/** Pauses Spotify and Music while the assistant listens, and resumes only what it paused itself. */
export class MediaPauser {
  private paused = new Set<Player>();
  private wanted = false;
  private refused = new Set<Player>();
  private work: Promise<void> = Promise.resolve();

  constructor(private log: (line: string) => void, private run: Run = runProgram) {}

  pause(): Promise<void> {
    if (this.wanted) return this.work;
    this.wanted = true;
    return this.next(async () => {
      if (!this.wanted) return;
      await Promise.all(
        PLAYERS.map(async (p) => {
          if (this.refused.has(p) || !(await this.isOpen(p))) return;
          const r = await this.run("osascript", ["-e", pauseScript(p)], { timeoutMs: 60_000 }); // macOS may be asking for permission
          if (r.code === 0 && r.stdout.trim() === "paused") this.paused.add(p);
          else if (/-1743/.test(r.stderr)) {
            this.refused.add(p);
            this.log(`media: not allowed to pause ${p} (System Settings → Privacy & Security → Automation)`);
          }
        }),
      );
    });
  }

  resume(): Promise<void> {
    if (!this.wanted) return this.work;
    this.wanted = false;
    return this.next(async () => {
      if (this.wanted) return; // listening again already
      const mine = [...this.paused];
      this.paused.clear();
      for (const p of mine) if (await this.isOpen(p)) await this.run("osascript", ["-e", resumeScript(p)], { timeoutMs: 10_000 });
    });
  }

  /** On quitting there is no time to wait, so leave it to a separate process. */
  resumeOnQuit(): void {
    for (const p of this.paused) {
      const script = `if application "${p}" is running then\n${resumeScript(p)}\nend if`;
      spawn("osascript", ["-e", script], { detached: true, stdio: "ignore" }).unref();
    }
    this.paused.clear();
  }

  /** Checked first, because a script that names an app would open it. */
  private async isOpen(p: Player): Promise<boolean> {
    return (await this.run("pgrep", ["-x", p], { timeoutMs: 5000 })).code === 0;
  }

  private next(step: () => Promise<void>): Promise<void> {
    this.work = this.work.then(step).catch((e) => this.log(`media: ${(e as Error).message}`));
    return this.work;
  }
}
