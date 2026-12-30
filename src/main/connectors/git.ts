import { run } from "../util.js";

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run("git", args, { cwd, timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout.trim();
}

export const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Written into every open folder by a VS Code extension; it is neither the user's work nor Copilot's. */
const NOT_WORK = ":(exclude).github/modernize";

/** Uncommitted files, one per line ("" when clean). */
export const uncommitted = (cwd: string) => git(cwd, "status", "--porcelain", "--untracked-files=all", "--", ".", NOT_WORK);
export const stageAll = (cwd: string) => git(cwd, "add", "-A", "--", ".", NOT_WORK);
export const currentBranch = (cwd: string) => git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
export const branchExists = async (cwd: string, branch: string) => (await run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd })).code === 0;
