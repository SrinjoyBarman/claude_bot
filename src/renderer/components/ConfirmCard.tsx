import { useState } from "react";
import type { ConfirmRequest } from "../../shared/types";
import { Icon } from "./Icons";

export function ConfirmCard({ req }: { req: ConfirmRequest }) {
  const [feedback, setFeedback] = useState("");
  return (
    <div className="card confirm">
      <div className="confirm-head">
        <span className="round-icon"><Icon name="shield" /></span>
        <div>
          <div className="card-label">Approval required</div>
          <div className="card-title">{req.title}</div>
        </div>
      </div>
      <pre className="confirm-details">{req.details}</pre>
      <div className="hint">Say "yes" or "go forward", "no" or "reject", or tell Claude what to change.</div>
      <div className="row">
        <button className="btn primary" onClick={() => window.bot.decide(req.id, { decision: "approve" })}><Icon name="check" size={16} />Approve</button>
        <button className="btn" onClick={() => window.bot.decide(req.id, { decision: "reject", feedback: feedback || undefined })}>Reject</button>
      </div>
      <input className="input" placeholder="Or type a change and press Enter…" value={feedback} onChange={(e) => setFeedback(e.target.value)} onKeyDown={(e) => e.key === "Enter" && feedback && window.bot.decide(req.id, { decision: "reject", feedback })} />
    </div>
  );
}
