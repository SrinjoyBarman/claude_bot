import type { ChatItem, ConversationMeta, OrbState, PanelView } from "../shared/types";

/** What the panel shows when. No React or Electron import, so it can be unit tested. */

const LABEL: Record<OrbState, string> = {
  idle: "Ready",
  listening: "Listening…",
  transcribing: "Got it…",
  thinking: "Working…",
  speaking: "Speaking",
  confirm: "Needs your OK",
  paused: "Paused",
  error: "Error",
};
export const orbLabel = (s: OrbState, wakeWord?: string) => (s === "idle" && wakeWord ? `Say "${wakeWord}…"` : LABEL[s]);

/** Claude is doing something that Stop would end. */
export const isBusy = (s: OrbState) => s === "listening" || s === "thinking" || s === "speaking" || s === "confirm";

export interface Listening {
  orb: OrbState;
  /** Listening started fresh, so the large listening view may cover the chat. */
  fresh: boolean;
}

/**
 * Follow the state changes. Listening that starts while Claude is working, speaking or asking for approval is not
 * fresh: the reply or the approval card has to stay readable.
 */
export function nextListening(prev: Listening, orb: OrbState): Listening {
  if (orb !== "listening" && orb !== "transcribing") return { orb, fresh: false };
  if (prev.orb === "listening" || prev.orb === "transcribing") return { orb, fresh: prev.fresh };
  return { orb, fresh: orb === "listening" && (prev.orb === "idle" || prev.orb === "paused" || prev.orb === "error") };
}

export const showListeningView = (l: Listening, view: PanelView, approvals: number) => l.fresh && view === "chat" && approvals === 0;

export type ToolItem = Extract<ChatItem, { kind: "tool" }>;

/** The tools used since the last thing the user said. */
export function currentSteps(items: ChatItem[]): ToolItem[] {
  const start = items.findLastIndex((i) => i.kind === "user");
  return items.slice(start + 1).filter((i): i is ToolItem => i.kind === "tool");
}

export const toolLabel = (name: string) => name.replace(/__/g, " › ").replace(/_/g, " ");

export function searchConversations(list: ConversationMeta[], query: string): ConversationMeta[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((c) => words.every((w) => c.title.toLowerCase().includes(w)));
}

/** "claude-opus-5-5" → "Claude Opus 5.5" */
export function modelLabel(id: string): string {
  const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (!m) return id;
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
}

export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
