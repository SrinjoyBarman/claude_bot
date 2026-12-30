// Types shared between the main process and the overlay renderer.

export type OrbState = "idle" | "listening" | "transcribing" | "thinking" | "speaking" | "confirm" | "paused" | "error";

export type ChatItem =
  | { id: string; kind: "user"; text: string; ts: number }
  | { id: string; kind: "assistant"; text: string; ts: number; streaming?: boolean }
  | { id: string; kind: "progress"; text: string; ts: number }
  | { id: string; kind: "tool"; name: string; status: "running" | "done" | "error" | "rejected"; summary: string; ts: number }
  | { id: string; kind: "error"; text: string; ts: number };

export interface ConfirmRequest {
  id: string;
  title: string;
  details: string; // human-readable description of exactly what will be written
  tool: string;
  /** Short version read aloud before "Approve or reject?" (default: the title) */
  spoken?: string;
}

export type ConfirmDecision = { decision: "approve" } | { decision: "reject"; feedback?: string };

export type JobStatus = "running" | "ready_for_review" | "needs_attention" | "done" | "cancelled";
export interface JobInfo {
  id: string;
  kind: "claude_code" | "copilot" | "computer_use";
  title: string;
  status: JobStatus;
  detail: string;
  startedAt: number;
  costUsd?: number;
}

export type EntryType = "expense" | "income" | "investment";
export interface FinanceEntry {
  id: string;
  date: string; // YYYY-MM-DD
  type: EntryType;
  amount: number; // INR
  category: string;
  note?: string;
  createdAt: number;
}
export interface MonthSummary {
  month: string; // YYYY-MM
  income: number;
  incomeAssumed: boolean; // true when no income was logged and the saved monthly salary was used
  expenses: number;
  investments: number;
  savings: number;
  byCategory: { category: string; amount: number }[];
  entries: FinanceEntry[];
}

export interface SecretField { key: string; label: string; set: boolean; help?: string }

export interface StatusInfo {
  wakeMode: "porcupine" | "whisper" | "hotkey-only";
  wakeWord: string;
  /** For the greeting; may be empty. */
  userName: string;
  model: string;
  sttReady: boolean;
  voice: { available: boolean; taught: boolean; detail: string };
  connectors: { name: string; ok: boolean; detail: string }[];
}

/** IPC channels: main → renderer events */
export type PanelView = "chat" | "history" | "finance" | "settings";

export interface ConversationMeta {
  id: string;
  title: string;
  startedAt: number;
  updatedAt: number;
  /** number of user messages */
  count: number;
  /** true for the conversation Claude is in right now */
  current?: boolean;
}

export interface MainEvents {
  "orb:state": OrbState;
  /** What Claude is doing right now (null when the turn is over); `since` is when the request started. */
  activity: { text: string; since: number } | null;
  "chat:item": ChatItem;
  "chat:delta": { id: string; delta: string };
  "chat:reset": null;
  /** Replace the transcript (a saved conversation was reopened). */
  "chat:load": ChatItem[];
  "conversations:changed": null;
  "confirm:request": ConfirmRequest;
  "confirm:resolved": { id: string };
  "jobs:update": JobInfo[];
  "ui:show": PanelView;
  "audio:level": number;
  "voice:paused": boolean;
  /** The panel shows in screenshots until this time (null: hidden from them). */
  "screenshots:until": number | null;
  "status:update": StatusInfo;
  "finance:changed": null;
  "finance:open": { month: string };
}
