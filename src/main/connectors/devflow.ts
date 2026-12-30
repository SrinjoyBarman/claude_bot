import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { defineTool, type AgentTool, type ToolContext } from "../agent/tools.js";
import type { Job, JobManager } from "../agent/jobs.js";
import { CONFIG_DIR, loadRepos, type RepoEntry, type Settings } from "../config.js";
import { getSecret } from "../secrets.js";
import { run, truncate } from "../util.js";
import type { VsCodeBridge } from "./vscodeBridge.js";

const WORKTREES = path.join(CONFIG_DIR, "worktrees");

function repoOrThrow(name: string): RepoEntry & { name: string } {
  const repos = loadRepos();
  const r = repos[name];
  if (!r) throw new Error(`Unknown repo "${name}". Known: ${Object.keys(repos).join(", ") || "none"} — ask the user and call save_repo.`);
  if (!fs.existsSync(path.join(r.path, ".git"))) throw new Error(`${r.path} is not a git repository`);
  return { ...r, name };
}

async function git(cwd: string, ...args: string[]) {
  const r = await run("git", args, { cwd, timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout.trim();
}

const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/**
 * Developer workflows:
 *  - Copilot: open the repo in VS Code and hand the prompt to Copilot Chat (agent mode).
 *  - Claude: run Claude Code headless (Agent SDK) in an isolated git worktree on a new branch,
 *    then stop for human review. PRs are raised only on explicit request.
 */
export class DevFlow {
  private waiting: (() => void)[] = [];

  constructor(private settings: Settings, private jobs: JobManager, private bridge: VsCodeBridge) {}

  private async slot(job: Job): Promise<void> {
    const signal = job.abort.signal;
    while (this.jobs.running("claude_code").length > this.settings.claudeCode.maxConcurrent) {
      this.jobs.update(job.id, { detail: "Queued — waiting for a free slot" });
      await new Promise<void>((r) => {
        this.waiting.push(r);
        signal.addEventListener("abort", () => r(), { once: true });
      });
      if (signal.aborted) throw new Error("cancelled");
    }
  }

  private release(): void {
    this.waiting.shift()?.();
  }

  async startClaude(repoName: string, ticket: string, title: string, task: string): Promise<Job> {
    const repo = repoOrThrow(repoName);
    const base = repo.defaultBranch ?? (await git(repo.path, "rev-parse", "--abbrev-ref", "HEAD"));
    const branch = `claude/${slug(ticket)}`;
    const wt = path.join(WORKTREES, slug(repo.name), slug(ticket));
    if (fs.existsSync(wt)) throw new Error(`A worktree for ${ticket} already exists at ${wt}. Review or discard that job first.`);
    const exists = await run("git", ["rev-parse", "--verify", "--quiet", branch], { cwd: repo.path });
    if (exists.code === 0) throw new Error(`Branch ${branch} already exists in ${repo.name}.`);
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    await git(repo.path, "worktree", "add", "-b", branch, wt, base);

    const job = this.jobs.create("claude_code", `${ticket}: ${title}`, { repo: repo.name, repoPath: repo.path, worktree: wt, branch, base, platform: repo.platform ?? "github", ticket });
    void this.runClaude(job, repo, task).catch((e) => this.jobs.update(job.id, { status: "needs_attention", detail: (e as Error).message }));
    return job;
  }

  private async runClaude(job: Job, repo: RepoEntry & { name: string }, task: string): Promise<void> {
    await this.slot(job);
    const wt = String(job.data.worktree);
    try {
      const { query } = await import("@anthropic-ai/claude-agent-sdk");
      const checks = [repo.testCommand, repo.lintCommand].filter(Boolean) as string[];
      const allowedBash = ["npm install", "npm ci", "npm run", "npm test", "npx", "pnpm", "yarn", "node", "ls", "cat", "git status", "git diff", "git log", ...checks].map((c) => `Bash(${c}:*)`);
      const env: Record<string, string> = { ...(process.env as Record<string, string>) };
      const key = getSecret("ANTHROPIC_API_KEY");
      if (key) env.ANTHROPIC_API_KEY = key;

      const prompt = `${task}

Work only inside this repository. When finished, verify with ${checks.length ? checks.map((c) => `\`${c}\``).join(" and ") : "the project's tests/lint if they exist"}.
Leave all changes uncommitted for human review: do not commit, push, or open pull requests.
End with a short summary: what changed (files), how you verified it, and anything the reviewer should check.`;

      let lastNote = "Working…";
      for await (const msg of query({
        prompt,
        options: {
          cwd: wt,
          env,
          abortController: job.abort,
          permissionMode: "acceptEdits",
          allowedTools: ["Read", "Edit", "Write", "Glob", "Grep", "TodoWrite", ...allowedBash],
          disallowedTools: ["Bash(git push:*)", "Bash(git commit:*)", "Bash(gh:*)", "Bash(rm -rf:*)", "WebFetch", "WebSearch"],
          canUseTool: async (toolName) => ({ behavior: "deny", message: `${toolName} is not allowed in this unattended run. Continue without it and mention it in your summary.` }),
          settingSources: ["project"],
          systemPrompt: { type: "preset", preset: "claude_code", append: `You are running unattended for ticket ${String(job.data.ticket)} on branch ${String(job.data.branch)} in a dedicated git worktree. A human reviews your changes afterwards.` },
          maxTurns: this.settings.claudeCode.maxTurns,
          maxBudgetUsd: this.settings.claudeCode.maxBudgetUsd,
        },
      })) {
        if (msg.type === "assistant") {
          for (const b of msg.message.content) {
            if (b.type === "text" && b.text.trim()) lastNote = b.text.trim().split("\n")[0].slice(0, 160);
            if (b.type === "tool_use") lastNote = `${b.name}…`;
          }
          this.jobs.update(job.id, { detail: lastNote });
        } else if (msg.type === "result") {
          const stat = await run("git", ["status", "--short"], { cwd: wt });
          const files = stat.stdout.trim().split("\n").filter(Boolean);
          job.data.summary = msg.subtype === "success" ? msg.result : `Run ended: ${msg.subtype}`;
          this.jobs.update(job.id, {
            costUsd: msg.total_cost_usd,
            status: msg.subtype === "success" && files.length ? "ready_for_review" : "needs_attention",
            detail: msg.subtype === "success" ? `${files.length} file(s) changed — ready for review` : `Stopped: ${msg.subtype}`,
          });
        }
      }
    } finally {
      this.release();
    }
  }

  private job(id: string): Job {
    const job = this.jobs.get(id);
    if (!job || job.kind !== "claude_code") throw new Error(`No Claude Code job ${id}`);
    return job;
  }

  async raisePr(id: string, title: string, body: string, draft: boolean): Promise<string> {
    const job = this.job(id);
    const wt = String(job.data.worktree);
    const branch = String(job.data.branch);
    if ((await run("git", ["status", "--porcelain"], { cwd: wt })).stdout.trim()) {
      await git(wt, "add", "-A");
      await git(wt, "commit", "-m", `${title}\n\n${body}`);
    }
    await git(wt, "push", "-u", "origin", branch);
    if (job.data.platform === "azure") {
      this.jobs.update(id, { status: "done", detail: "Branch pushed" });
      return `Pushed ${branch}. Now create the pull request with the Azure DevOps tools: source ${branch} → target ${String(job.data.base)}, title "${title}".`;
    }
    const args = ["pr", "create", "--base", String(job.data.base), "--head", branch, "--title", title, "--body", body];
    if (draft) args.push("--draft");
    const r = await run("gh", args, { cwd: wt, timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`gh pr create failed: ${r.stderr.trim()} (is gh installed and logged in?)`);
    this.jobs.update(id, { status: "done", detail: `PR: ${r.stdout.trim()}` });
    return `Pull request created: ${r.stdout.trim()}`;
  }

  async discard(id: string): Promise<string> {
    const job = this.job(id);
    if (job.status === "running") this.jobs.cancel(id);
    await git(String(job.data.repoPath), "worktree", "remove", "--force", String(job.data.worktree));
    await run("git", ["branch", "-D", String(job.data.branch)], { cwd: String(job.data.repoPath) });
    this.jobs.update(id, { status: "cancelled", detail: "Discarded" });
    return `Discarded the worktree and branch ${String(job.data.branch)}.`;
  }

  tools(): AgentTool[] {
    return [
      defineTool({
        name: "copilot_assign",
        description: "Hand a coding task to GitHub Copilot: opens the repo in VS Code and submits the prompt to Copilot Chat in agent mode.",
        kind: "write",
        schema: z.object({ repo: z.string().describe("Repo name from list_repos"), ticket: z.string(), prompt: z.string().min(20).describe("Self-contained task prompt for Copilot") }),
        describe: (i) => ({ card: `Copilot (agent mode) in ${i.repo} for ${i.ticket}:\n\n${i.prompt}`, spoken: `Give ${i.ticket} to Copilot in ${i.repo}` }),
        run: async (i) => {
          const repo = repoOrThrow(i.repo);
          const res = await this.bridge.sendToCopilot(repo.path, `[${i.ticket}] ${i.prompt}`);
          const job = this.jobs.create("copilot", `${i.ticket} → Copilot`, { repo: repo.name });
          this.jobs.update(job.id, { status: "done", detail: `Sent to Copilot in ${repo.name}` });
          return res;
        },
      }),
      defineTool({
        name: "claude_code_start",
        description: "Start Claude Code headless on a ticket: new branch claude/<ticket> in a separate worktree, edits files, runs checks, then stops for human review (no commit/push/PR). Runs in the background.",
        kind: "write",
        schema: z.object({
          repo: z.string(),
          ticket: z.string().describe("Ticket key, e.g. WEB-123"),
          title: z.string(),
          task: z.string().min(30).describe("Full task: goal, acceptance criteria, ticket description, any relevant files or links"),
        }),
        describe: (i) => ({ card: `Claude Code on ${i.repo} → branch claude/${slug(i.ticket)}\n${i.title}\n\n${truncate(i.task, 1200)}`, spoken: `Start Claude Code on ${i.ticket} in ${i.repo}` }),
        run: async (i) => {
          const job = await this.startClaude(i.repo, i.ticket, i.title, i.task);
          return `Started job ${job.id} on branch ${String(job.data.branch)}. It runs in the background; the user is told when it is ready for review.`;
        },
      }),
      defineTool({
        name: "dev_jobs",
        description: "List background jobs (Claude Code runs, Copilot hand-offs) with status, summary and changed files.",
        kind: "read",
        schema: z.object({}),
        describe: () => "list jobs",
        run: async () => {
          const out = [];
          for (const j of this.jobs.list()) {
            let files = "";
            if (j.kind === "claude_code" && j.data.worktree && fs.existsSync(String(j.data.worktree))) {
              files = (await run("git", ["status", "--short"], { cwd: String(j.data.worktree) })).stdout.trim();
            }
            out.push({ id: j.id, kind: j.kind, title: j.title, status: j.status, detail: j.detail, branch: j.data.branch, costUsd: j.costUsd, summary: j.data.summary, changedFiles: files || undefined });
          }
          return JSON.stringify(out, null, 1) || "No jobs.";
        },
      }),
      defineTool({
        name: "review_changes",
        description: "Open a Claude Code job's worktree in VS Code with the Source Control (diff) view so the user can review, and return the diff stat.",
        kind: "read",
        schema: z.object({ job_id: z.string() }),
        describe: (i) => `review ${i.job_id}`,
        run: async (i, _ctx: ToolContext) => {
          const job = this.job(i.job_id);
          await this.bridge.showChanges(String(job.data.worktree));
          const stat = await run("git", ["diff", "--stat", "HEAD"], { cwd: String(job.data.worktree) });
          const untracked = await run("git", ["ls-files", "--others", "--exclude-standard"], { cwd: String(job.data.worktree) });
          return `Opened in VS Code.\n${stat.stdout}${untracked.stdout ? `\nNew files:\n${untracked.stdout}` : ""}`;
        },
      }),
      defineTool({
        name: "raise_pr",
        description: "After the user reviewed a Claude Code job: commit its changes, push the branch and open a pull request (GitHub via gh; Azure DevOps: pushes, then use the Azure DevOps tools to create the PR). Only when the user explicitly asks.",
        kind: "write",
        schema: z.object({ job_id: z.string(), title: z.string(), body: z.string(), draft: z.boolean().default(false) }),
        describe: (i) => {
          const j = this.jobs.get(i.job_id);
          return {
            card: `Commit, push ${String(j?.data.branch ?? "?")} and open a ${i.draft ? "draft " : ""}PR → ${String(j?.data.base ?? "?")}\nTitle: ${i.title}\n\n${i.body}`,
            spoken: `Push the changes and open a ${i.draft ? "draft " : ""}pull request, ${i.title}`,
          };
        },
        run: async (i) => this.raisePr(i.job_id, i.title, i.body, i.draft),
      }),
      defineTool({
        name: "discard_job",
        description: "Discard a Claude Code job: stop it if running and delete its worktree and branch.",
        kind: "write",
        schema: z.object({ job_id: z.string() }),
        describe: (i) => ({
          card: `Discard job ${i.job_id} (deletes its worktree and branch ${String(this.jobs.get(i.job_id)?.data.branch ?? "")})`,
          spoken: `Delete the changes for ${this.jobs.get(i.job_id)?.title ?? "this job"}`,
        }),
        run: async (i) => this.discard(i.job_id),
      }),
      defineTool({
        name: "github_prs",
        description: "List open pull requests in a configured GitHub repo (via gh).",
        kind: "read",
        schema: z.object({ repo: z.string(), author: z.string().optional().describe('"@me" for the user\'s own') }),
        describe: (i) => `PRs in ${i.repo}`,
        run: async (i) => {
          const repo = repoOrThrow(i.repo);
          const args = ["pr", "list", "--json", "number,title,author,headRefName,url,reviewDecision,isDraft"];
          if (i.author) args.push("--author", i.author);
          const r = await run("gh", args, { cwd: repo.path });
          if (r.code !== 0) throw new Error(r.stderr.trim() || "gh failed (install and run gh auth login)");
          return r.stdout;
        },
      }),
    ];
  }
}
