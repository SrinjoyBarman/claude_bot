import type { Job, JobManager } from "../agent/jobs.js";
import { run, truncate } from "../util.js";
import { branchExists, currentBranch, git, slug, stageAll, uncommitted } from "./git.js";

/** How often Claude sends problems back to Copilot before handing over to the user. */
export const FIX_ROUNDS = 2;
const CHECK_TIMEOUT_MS = 10 * 60_000;

export interface CopilotRepo { name: string; path: string; defaultBranch?: string; platform?: "github" | "azure"; testCommand?: string; lintCommand?: string }
export interface CopilotTask { repo: CopilotRepo; ticket: string; prompt: string; models: string[] }
export interface CopilotOutcome { status: "finished" | "waiting" | "error"; detail: string }
export interface CopilotBridge {
  startCopilot(folder: string, prompt: string, models: string[]): Promise<{ id: string; model: string | null }>;
  waitForCopilot(folder: string, id: string, signal: AbortSignal): Promise<CopilotOutcome>;
  cancelCopilot(folder: string): Promise<void>;
}
export interface CommandResult { command: string; ok: boolean; output: string }
export interface ReviewInput { cwd: string; ticket: string; task: string; diff: string; stat: string; checks: CommandResult[]; signal: AbortSignal }
export interface Verdict { ok: boolean; summary: string; problems: string[] }

/**
 * Hands tickets to Copilot Chat ("Allow all") on a branch copilot/<ticket> in the repo folder itself, then has
 * Claude check the result and send problems back. One ticket at a time per repo, because they share the folder.
 */
export class CopilotRunner {
  private tasks = new Map<string, CopilotTask>();
  private queues = new Map<string, Promise<void>>();

  constructor(private jobs: JobManager, private bridge: CopilotBridge, private review: (i: ReviewInput) => Promise<Verdict>) {}

  async start(task: CopilotTask): Promise<Job> {
    const { repo, ticket } = task;
    const branch = `copilot/${slug(ticket)}`;
    if (this.forRepo(repo.path).some((j) => j.data.branch === branch && j.status === "running")) throw new Error(`Copilot is already working on ${ticket}.`);
    if (await branchExists(repo.path, branch)) throw new Error(`Branch ${branch} already exists in ${repo.name}. Review or discard that work first.`);
    // With something already queued, the folder is checked when this ticket's turn comes.
    if (!this.queues.has(repo.path)) await this.assertFree(repo.path);
    const job = this.jobs.create("copilot", `${ticket}: Copilot`, { repo: repo.name, repoPath: repo.path, branch, platform: repo.platform ?? "github", ticket });
    this.tasks.set(job.id, task);
    if (this.queues.has(repo.path)) this.jobs.update(job.id, { detail: "Queued: Copilot is busy with another ticket in this repo" });
    this.enqueue(job, () => this.begin(job, task));
    return job;
  }

  /** Check again, e.g. after the user answered a question Copilot asked in VS Code. */
  recheck(job: Job): void {
    const task = this.tasks.get(job.id);
    if (!task || !job.data.baseSha) throw new Error("Copilot never started on this job, so there is nothing to check.");
    if (job.status === "running") throw new Error("This job is still running.");
    job.abort = new AbortController();
    this.jobs.update(job.id, { status: "running", detail: "Checking again…" });
    this.enqueue(job, async () => {
      job.data.waiting = false;
      await this.checkAndFix(job, task);
    });
  }

  /** Delete the job's branch. Never throws away uncommitted files. */
  async discard(job: Job): Promise<string> {
    const cwd = String(job.data.repoPath);
    const branch = String(job.data.branch);
    if (job.status === "running") throw new Error("Copilot is still working on this. Cancel it first.");
    if (job.data.baseSha && (await branchExists(cwd, branch))) {
      if ((await currentBranch(cwd)) === branch) {
        const left = await uncommitted(cwd);
        if (left) throw new Error(`There are uncommitted files on ${branch}, so I left it alone. Commit, stash or remove them first:\n${truncate(left, 600)}`);
        await git(cwd, "switch", String(job.data.base));
      }
      await git(cwd, "branch", "-D", branch);
    }
    job.data.waiting = false;
    this.jobs.update(job.id, { status: "cancelled", detail: "Discarded" });
    return `Deleted the branch ${branch}.`;
  }

  private forRepo(path: string): Job[] {
    return this.jobs.list().filter((j) => j.kind === "copilot" && j.data.repoPath === path);
  }

  private async assertFree(cwd: string): Promise<void> {
    const stuck = this.forRepo(cwd).find((j) => j.data.waiting);
    if (stuck) throw new Error(`Copilot is still waiting for an answer about ${String(stuck.data.ticket)} in VS Code. Answer it and check that job again, or discard it.`);
    const left = await uncommitted(cwd);
    if (left) throw new Error(`The repo folder has uncommitted work, so Copilot was not started. Commit or stash it first:\n${truncate(left, 600)}`);
  }

  private enqueue(job: Job, work: () => Promise<void>): void {
    const path = String(job.data.repoPath);
    const next = (this.queues.get(path) ?? Promise.resolve()).then(async () => {
      if (job.abort.signal.aborted) return;
      try {
        await work();
      } catch (e) {
        if (!job.abort.signal.aborted) this.jobs.update(job.id, { status: "needs_attention", detail: (e as Error).message });
      }
    });
    this.queues.set(path, next);
    void next.then(() => this.queues.get(path) === next && this.queues.delete(path));
  }

  private async begin(job: Job, task: CopilotTask): Promise<void> {
    const cwd = task.repo.path;
    await this.assertFree(cwd);
    const base = task.repo.defaultBranch ?? (await currentBranch(cwd));
    const branch = String(job.data.branch);
    await git(cwd, "switch", "-c", branch, base);
    Object.assign(job.data, { base, baseSha: await git(cwd, "rev-parse", "HEAD") });
    if (await this.send(job, task, copilotPrompt(task, branch))) await this.checkAndFix(job, task);
  }

  /** One Copilot chat, start to finish. False if it needs the user. */
  private async send(job: Job, task: CopilotTask, prompt: string): Promise<boolean> {
    const cwd = task.repo.path;
    const signal = job.abort.signal;
    this.jobs.update(job.id, { detail: "Opening Copilot…" });
    const { id, model } = await this.bridge.startCopilot(cwd, prompt, task.models);
    job.data.model = model;
    if (!signal.aborted) this.jobs.update(job.id, { detail: `Copilot is working${model ? ` (${model})` : ""}…` });
    let out: CopilotOutcome;
    try {
      signal.throwIfAborted();
      out = await this.bridge.waitForCopilot(cwd, id, signal);
    } catch (e) {
      if (signal.aborted) await this.bridge.cancelCopilot(cwd).catch(() => {});
      throw e;
    }
    if (out.status === "finished") return true;
    job.data.waiting = out.status === "waiting";
    const detail = out.status === "waiting" ? `Copilot is asking something in VS Code${out.detail ? ` (${out.detail})` : ""}. Answer it there, then ask me to check it again.` : `Copilot stopped: ${out.detail}`;
    this.jobs.update(job.id, { status: "needs_attention", detail });
    return false;
  }

  private async checkAndFix(job: Job, task: CopilotTask): Promise<void> {
    const { signal } = job.abort;
    const cwd = task.repo.path;
    const branch = String(job.data.branch);
    const base = String(job.data.baseSha);
    for (let round = 0; ; round++) {
      const [on, head] = [await currentBranch(cwd), await git(cwd, "rev-parse", "HEAD")];
      if (on !== branch) throw new Error(`The repo is now on ${on}, not ${branch}, so I stopped without checking or committing.`);
      if (head !== base && head !== job.data.commit) throw new Error(`There are commits on ${branch} that I didn't make, so I stopped. Please look at them.`);
      await stageAll(cwd);
      const stat = await git(cwd, "diff", "--cached", "--stat", base);
      if (!stat) throw new Error("Copilot finished without changing any files.");

      this.jobs.update(job.id, { detail: "Claude is checking the changes…" });
      const checks: CommandResult[] = [];
      for (const command of [task.repo.testCommand, task.repo.lintCommand]) {
        if (!command) continue;
        const r = await run("/bin/zsh", ["-lc", command], { cwd, timeoutMs: CHECK_TIMEOUT_MS });
        signal.throwIfAborted();
        checks.push({ command, ok: r.code === 0, output: `${r.stdout}\n${r.stderr}`.trim().slice(-8000) });
      }
      let verdict: Verdict | null = null;
      let failed = "";
      try {
        verdict = await this.review({ cwd, ticket: task.ticket, task: task.prompt, diff: await git(cwd, "diff", "--cached", base), stat, checks, signal });
      } catch (e) {
        failed = (e as Error).message;
      }
      signal.throwIfAborted();

      if (verdict && !verdict.ok && verdict.problems.length && round < FIX_ROUNDS) {
        this.jobs.update(job.id, { detail: `Sending ${verdict.problems.length} problem(s) back to Copilot (${round + 1} of ${FIX_ROUNDS})…` });
        if (!(await this.send(job, task, fixPrompt(task, branch, verdict.problems)))) return;
        continue;
      }

      // Committed locally, never pushed, so the next ticket starts from a clean folder.
      if (await git(cwd, "diff", "--cached", "--name-only")) await git(cwd, "commit", "-m", `${task.ticket}: changes by Copilot`);
      job.data.commit = await git(cwd, "rev-parse", "HEAD");
      Object.assign(job.data, { summary: verdict?.summary, problems: verdict?.problems, stat, checks: checks.map((c) => `${c.command}: ${c.ok ? "passed" : "FAILED"}`) });
      const red = checks.filter((c) => !c.ok).map((c) => c.command);
      const files = stat.split("\n").length - 1;
      if (verdict?.ok) {
        const note = red.length ? `, but ${red.join(" and ")} fails (Claude thinks it isn't caused by this change)` : checks.length ? "; checks passed" : "; no test or lint command is set for this repo";
        this.jobs.update(job.id, { status: "ready_for_review", detail: `${files} file(s) changed on ${branch}${note}` });
      } else {
        const why = failed ? `Claude couldn't check the changes: ${failed}` : `Still not right after ${round} fix(es): ${truncate(verdict!.problems.join("; ") || verdict!.summary, 300)}`;
        this.jobs.update(job.id, { status: "needs_attention", detail: why });
      }
      return;
    }
  }
}

const rules = (branch: string) => `Rules:
- Work only inside this repository, on the current branch (${branch}). Do not switch branches.
- Do not commit, push or open pull requests: leave the changes uncommitted.
- Do not delete files or change settings that have nothing to do with this task.
- Finish the whole task without asking questions. If something is unclear, make the most sensible choice and say so at the end.`;

// Starts with "[ticket]", so a prompt can never be read as a chat command such as "/clear".
export const copilotPrompt = (t: CopilotTask, branch: string) => `[${t.ticket}] ${t.prompt}\n\n${rules(branch)}`;

export const fixPrompt = (t: CopilotTask, branch: string, problems: string[]) => `[${t.ticket}] This task was already attempted; the changes are uncommitted in this folder. A reviewer found problems. Fix them and keep the rest.

Problems:
${problems.map((p, i) => `${i + 1}. ${p}`).join("\n")}

Original task:
${t.prompt}

${rules(branch)}`;
