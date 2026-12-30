import { toolLabel, type ToolItem } from "../panelState";
import { Icon } from "./Icons";

const SHOWN = 5;
const STATUS: Record<ToolItem["status"], string> = { running: "In progress…", done: "Done", error: "Failed", rejected: "Rejected" };

/** What Claude is doing now, and the steps so far. There is no percentage: the number of steps isn't known in advance. */
export function WorkingCard({ text, elapsed, steps, waiting }: { text: string; elapsed: number; steps: ToolItem[]; waiting: boolean }) {
  const hidden = Math.max(0, steps.length - SHOWN);
  return (
    <div className="card working">
      <div className="working-head">
        <span className="round-icon"><Icon name="code" /></span>
        <div className="working-main">
          <div className="working-line" aria-live="polite">
            <span className="working-text">{waiting ? "Waiting for your OK" : text}</span>
            <span className="working-time">{elapsed}s</span>
          </div>
          <div className={`progress-track ${waiting ? "still" : ""}`}><i /></div>
        </div>
      </div>
      {steps.length > 0 && (
        <ul className="steps">
          {hidden > 0 && <li className="muted small">{hidden} earlier {hidden === 1 ? "step" : "steps"}</li>}
          {steps.slice(hidden).map((s) => (
            <li key={s.id} className={`step step-${s.status}`} title={s.summary}>
              <span className="step-mark">{s.status === "done" ? <Icon name="check" size={12} /> : s.status === "running" ? null : "!"}</span>
              <span className="step-name">{toolLabel(s.name)}</span>
              <span className="step-status">{STATUS[s.status]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
