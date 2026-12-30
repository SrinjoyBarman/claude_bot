import type { ConfirmDecision, ConfirmRequest } from "../../shared/types.js";
import type { UiBridge } from "./tools.js";
import { classifyAnswer } from "./answer.js";
import { newId } from "../util.js";

export interface GateHooks {
  /** This request is now the one waiting for an answer: ask the user. */
  onAsk(req: ConfirmRequest): void;
  /** A spoken answer was neither yes, no nor a change; the request is still waiting. */
  onUnclear(req: ConfirmRequest): void;
  /** Answered (by voice, click or typing) or cancelled. */
  onSettled(req: ConfirmRequest): void;
}

/** Pending approval requests. Answered from the panel (click or typing) or by voice, oldest first. */
export class ConfirmGate {
  private pending = new Map<string, { req: ConfirmRequest; resolve: (d: ConfirmDecision) => void }>();
  hooks: GateHooks | null = null;

  constructor(private ui: UiBridge) {}

  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  private get first() {
    return this.pending.values().next().value;
  }

  /** The request an answer applies to. */
  get currentId(): string | null {
    return this.first?.req.id ?? null;
  }

  get current(): ConfirmRequest | null {
    return this.first?.req ?? null;
  }

  ask(title: string, details: string, tool: string, signal?: AbortSignal, spoken?: string): Promise<ConfirmDecision> {
    if (signal?.aborted) return Promise.resolve({ decision: "reject", feedback: "cancelled" });
    const req: ConfirmRequest = { id: newId(), title, details, tool, spoken };
    return new Promise((resolve) => {
      const finish = (d: ConfirmDecision) => {
        const wasCurrent = this.currentId === req.id;
        if (!this.pending.delete(req.id)) return;
        this.ui.emit("confirm:resolved", { id: req.id });
        this.hooks?.onSettled(req);
        resolve(d);
        const next = this.first;
        if (wasCurrent && next) this.hooks?.onAsk(next.req);
      };
      this.pending.set(req.id, { req, resolve: finish });
      signal?.addEventListener("abort", () => finish({ decision: "reject", feedback: "cancelled" }), { once: true });
      this.ui.emit("confirm:request", req);
      if (this.currentId === req.id) this.hooks?.onAsk(req);
    });
  }

  decide(id: string, d: ConfirmDecision): void {
    this.pending.get(id)?.resolve(d);
  }

  /** Apply a typed or spoken answer to the current request. An unclear spoken answer, or a "yes"
   *  that wasn't recognised as the user's voice (`trusted` false), leaves it waiting. */
  answer(text: string, byVoice: boolean, trusted = true): void {
    const current = this.first;
    if (!current) return;
    const t = text.trim();
    const a = classifyAnswer(t);
    if (a === "approve" && !trusted) this.hooks?.onUnclear(current.req);
    else if (a === "approve") current.resolve({ decision: "approve" });
    else if (a === "reject") current.resolve({ decision: "reject" });
    else if (a === "unclear" && byVoice) this.hooks?.onUnclear(current.req);
    else current.resolve({ decision: "reject", feedback: t }); // e.g. "change the subject to …"
  }

  rejectAll(reason = "cancelled"): void {
    // Newest first, so cancelling one doesn't ask the user about the next.
    for (const p of [...this.pending.values()].reverse()) p.resolve({ decision: "reject", feedback: reason });
  }
}
