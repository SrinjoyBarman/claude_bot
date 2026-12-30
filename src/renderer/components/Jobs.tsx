import type { JobInfo } from "../../shared/types";

const ICON: Record<JobInfo["status"], string> = { running: "◌", ready_for_review: "✓", needs_attention: "!", done: "✓", cancelled: "×" };

export function Jobs({ jobs }: { jobs: JobInfo[] }) {
  const visible = jobs.filter((j) => j.status !== "cancelled").slice(0, 6);
  if (!visible.length) return null;
  return (
    <div className="jobs">
      {visible.map((j) => (
        <div key={j.id} className={`job job-${j.status}`}>
          <span className={`job-icon ${j.status === "running" ? "spin" : ""}`}>{ICON[j.status]}</span>
          <div className="job-body">
            <div className="job-title">{j.title}</div>
            <div className="job-detail">
              {j.detail}
              {j.costUsd ? ` · $${j.costUsd.toFixed(2)}` : ""}
            </div>
          </div>
          {j.status === "running" && (
            <button className="icon-btn" title="Cancel" onClick={() => window.bot.cancelJob(j.id)}>×</button>
          )}
        </div>
      ))}
    </div>
  );
}
