import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JobManager, type Job } from "../src/main/agent/jobs";
import { CopilotRunner, type CopilotOutcome, type ReviewInput, type Verdict } from "../src/main/connectors/copilotRun";
import { uncommitted } from "../src/main/connectors/git";

let dir: string;
const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
const write = (f: string, s = "x") => {
  fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  fs.writeFileSync(path.join(dir, f), s);
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-test-"));
  g("init", "-q", "-b", "main");
  g("config", "user.name", "t");
  g("config", "user.email", "t@example.invalid");
  write("README.md");
  g("add", ".");
  g("commit", "-qm", "init");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const OK: Verdict = { ok: true, summary: "good", problems: [] };
const BAD: Verdict = { ok: false, summary: "bad", problems: ["a.txt is wrong"] };

function setup(o: { copilot?: ((prompt: string, n: number, signal: AbortSignal) => CopilotOutcome | Promise<CopilotOutcome>); review?: (i: ReviewInput, n: number) => Verdict; test?: string } = {}) {
  const prompts: string[] = [];
  const reviews: ReviewInput[] = [];
  let cancelled = 0;
  const jobs = new JobManager({ emit: () => {} } as never);
  const runner = new CopilotRunner(
    jobs,
    {
      startCopilot: async (_f, prompt) => ({ id: String(prompts.push(prompt)), model: "Model" }),
      waitForCopilot: async (_f, id, signal) => {
        const n = Number(id);
        if (o.copilot) return o.copilot(prompts[n - 1], n, signal);
        write(`file${n}.txt`);
        return { status: "finished", detail: "" };
      },
      cancelCopilot: async () => void cancelled++,
    },
    async (i) => (reviews.push(i), o.review ? o.review(i, reviews.length) : OK),
  );
  const start = (ticket = "WEB-1") => runner.start({ repo: { name: "app", path: dir, defaultBranch: "main", testCommand: o.test }, ticket, prompt: "Do the thing properly", models: [] });
  const settled = async (job: Job) => {
    for (let i = 0; i < 400 && job.status === "running"; i++) await new Promise((r) => setTimeout(r, 10));
    return job;
  };
  return { prompts, reviews, jobs, runner, start, settled, cancelled: () => cancelled };
}

describe("Copilot hand-off", () => {
  it("works on its own branch, is checked, and is committed there only", async () => {
    const t = setup({ test: "echo fine" });
    const job = await t.settled(await t.start());
    expect(job).toMatchObject({ status: "ready_for_review", title: "WEB-1: Copilot" });
    expect(job.detail).toMatch(/1 file\(s\) changed on copilot\/WEB-1; checks passed/);
    expect(t.reviews[0].diff).toContain("file1.txt");
    expect(t.reviews[0].checks).toEqual([{ command: "echo fine", ok: true, output: "fine" }]);
    expect(g("branch", "--show-current")).toBe("copilot/WEB-1");
    expect(g("status", "--porcelain")).toBe("");
    expect(g("log", "--oneline", "main").split("\n")).toHaveLength(1);
  });

  it("doesn't start over uncommitted work, and leaves it alone", async () => {
    write("mine.txt", "my work");
    const t = setup();
    await expect(t.start()).rejects.toThrow(/uncommitted work[\s\S]*mine\.txt/);
    expect(g("branch", "--show-current")).toBe("main");
    expect(fs.readFileSync(path.join(dir, "mine.txt"), "utf8")).toBe("my work");
    expect(t.prompts).toHaveLength(0);
  });

  it("ignores the files a VS Code extension drops in every folder", async () => {
    write(".github/modernize/.runtime/x.sh");
    expect(await uncommitted(dir)).toBe("");
    const t = setup();
    expect((await t.settled(await t.start())).status).toBe("ready_for_review");
    expect(g("show", "--name-only", "--format=", "HEAD")).toBe("file1.txt");
  });

  it("sends problems back twice at most, then asks the user", async () => {
    const t = setup({ review: () => BAD });
    const job = await t.settled(await t.start());
    expect(job.status).toBe("needs_attention");
    expect(job.detail).toMatch(/after 2 fix.*a\.txt is wrong/);
    expect(t.prompts).toHaveLength(3);
    expect(t.prompts[1]).toMatch(/1\. a\.txt is wrong[\s\S]*Do the thing properly/);
    expect(g("status", "--porcelain")).toBe(""); // committed, so the next ticket can start
  });

  it("is ready once a fix works", async () => {
    const t = setup({ review: (_i, n) => (n === 1 ? BAD : OK) });
    expect((await t.settled(await t.start())).status).toBe("ready_for_review");
    expect(t.prompts).toHaveLength(2);
    expect(t.reviews[1].diff).toMatch(/file1\.txt[\s\S]*file2\.txt/);
  });

  it("says so when tests fail for another reason, or the check itself fails", async () => {
    const red = setup({ test: "echo broken; exit 1" });
    expect((await red.settled(await red.start("A-1"))).detail).toMatch(/but echo broken; exit 1 fails/);
    const broken = setup({ review: () => { throw new Error("no credit"); } });
    const job = await broken.settled(await broken.start("A-2"));
    expect(job).toMatchObject({ status: "needs_attention", detail: "Claude couldn't check the changes: no credit" });
  });

  it("runs one ticket at a time in a repo, each from the default branch", async () => {
    let active = 0;
    let most = 0;
    const t = setup({
      copilot: async (_p, n) => {
        most = Math.max(most, ++active);
        await new Promise((r) => setTimeout(r, 30));
        write(`file${n}.txt`);
        active--;
        return { status: "finished", detail: "" };
      },
    });
    const [a, b] = [await t.start("WEB-1"), await t.start("WEB-2")];
    expect(b.detail).toMatch(/Queued/);
    await t.settled(a);
    await t.settled(b);
    expect([a.status, b.status, most]).toEqual(["ready_for_review", "ready_for_review", 1]);
    expect(g("show", "--name-only", "--format=", "copilot/WEB-2")).toBe("file2.txt");
    expect(g("ls-tree", "--name-only", "copilot/WEB-2")).not.toContain("file1.txt");
    await expect(t.start("WEB-1")).rejects.toThrow(/already exists/);
  });

  it("reports when Copilot is stuck on a question, blocks other tickets, and can be checked again", async () => {
    const t = setup({ copilot: () => ({ status: "waiting", detail: "run_in_terminal" }) });
    const job = await t.settled(await t.start());
    expect(job).toMatchObject({ status: "needs_attention" });
    expect(job.detail).toMatch(/asking something in VS Code/);
    await expect(t.start("WEB-2")).rejects.toThrow(/still waiting for an answer about WEB-1/);
    write("done.txt"); // the user allowed it and Copilot finished
    t.runner.recheck(job);
    expect((await t.settled(job)).status).toBe("ready_for_review");
  });

  it("stops if Copilot switched branch, committed, failed or did nothing", async () => {
    const cases: [string, () => void, RegExp][] = [
      ["B-1", () => { write("a"); g("switch", "-qc", "other"); }, /now on other/],
      ["B-2", () => { write("b"); g("add", "."); g("commit", "-qm", "own"); }, /commits on copilot\/B-2 that I didn't make/],
      ["B-3", () => {}, /without changing any files/],
    ];
    for (const [ticket, act, expected] of cases) {
      const t = setup({ copilot: () => (act(), { status: "finished", detail: "" }) });
      const job = await t.settled(await t.start(ticket));
      expect(job.status).toBe("needs_attention");
      expect(job.detail).toMatch(expected);
      expect(t.reviews).toHaveLength(0);
      if (g("status", "--porcelain")) { g("add", "."); g("commit", "-qm", "tidy"); }
    }
    const t = setup({ copilot: () => ({ status: "error", detail: "no such model" }) });
    expect((await t.settled(await t.start("B-4"))).detail).toBe("Copilot stopped: no such model");
  });

  it("cancels: tells Copilot to stop and doesn't check or commit", async () => {
    const t = setup({ copilot: (_p, _n, signal) => new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))) });
    const job = await t.start();
    while (!t.prompts.length) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    t.jobs.cancel(job.id);
    await new Promise((r) => setTimeout(r, 30));
    expect([job.status, t.cancelled(), t.reviews.length]).toEqual(["cancelled", 1, 0]);
  });

  it("discards only its own branch, and never uncommitted files", async () => {
    const t = setup();
    const job = await t.settled(await t.start());
    write("mine.txt");
    await expect(t.runner.discard(job)).rejects.toThrow(/mine\.txt/);
    fs.rmSync(path.join(dir, "mine.txt"));
    await t.runner.discard(job);
    expect(g("branch", "--format=%(refname:short)")).toBe("main");
  });
});
