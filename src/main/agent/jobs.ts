import type { JobInfo, JobStatus } from "../../shared/types.js";
import type { UiBridge } from "./tools.js";
import { newId } from "../util.js";

export interface Job extends JobInfo {
  abort: AbortController;
  /** Free-form data the connector keeps (worktree path, branch, repo…) */
  data: Record<string, unknown>;
}

/** Long-running background work (Claude Code runs, computer-use tasks). */
export class JobManager {
  private jobs = new Map<string, Job>();
  onFinished: ((job: Job) => void) | null = null;

  constructor(private ui: UiBridge) {}

  create(kind: JobInfo["kind"], title: string, data: Record<string, unknown> = {}): Job {
    const job: Job = { id: newId().slice(0, 8), kind, title, status: "running", detail: "Starting…", startedAt: Date.now(), abort: new AbortController(), data };
    this.jobs.set(job.id, job);
    this.push();
    return job;
  }

  update(id: string, patch: Partial<Pick<Job, "status" | "detail" | "costUsd" | "title">>): void {
    const job = this.jobs.get(id);
    if (!job) return;
    const wasRunning = job.status === "running";
    Object.assign(job, patch);
    this.push();
    if (wasRunning && job.status !== "running") this.onFinished?.(job);
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  running(kind?: JobInfo["kind"]): Job[] {
    return this.list().filter((j) => j.status === "running" && (!kind || j.kind === kind));
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status !== "running") return false;
    job.abort.abort();
    this.update(id, { status: "cancelled" as JobStatus, detail: "Cancelled" });
    return true;
  }

  private push(): void {
    this.ui.emit(
      "jobs:update",
      this.list().map(({ abort: _a, data: _d, ...info }) => info),
    );
  }
}
