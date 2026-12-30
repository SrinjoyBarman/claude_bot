import { app } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

/** User-editable config lives in ~/.claude_bot (templates are copied from ./config on first run). */
export const CONFIG_DIR = process.env.CLAUDE_BOT_HOME ?? path.join(os.homedir(), ".claude_bot");

export interface Settings {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  userName: string;
  voice: string; // macOS `say` voice; empty = system default
  speakReplies: boolean;
  wake: {
    mode: "auto" | "porcupine" | "whisper" | "hotkey-only";
    /** The word that wakes the assistant, e.g. "Slate, check my emails". */
    word: string;
    /** Other spellings whisper may produce for the word (it is matched case-insensitively). */
    aliases: string[];
    /** Words whisper writes for the wake word said on its own ("Lord" for "Claude"); count only as the whole utterance. */
    loneAliases: string[];
    /** Wake only on a greeting + the name ("Hey Claude"), never the bare name. */
    requireGreeting: boolean;
    greetings: string[];
    porcupineKeywordPath: string; // .ppn trained for the wake word on console.picovoice.ai
    sensitivity: number;
  };
  whisper: { binary: string; model: string; wakeModel: string };
  vad: { silenceMs: number; maxRecordMs: number; noSpeechTimeoutMs: number; /** After a spoken reply, listen this long for a follow-up without the wake word (0 = off). */ followUpSeconds: number };
  /** Listen to the user's voice only, once it has been taught in Settings. */
  voiceprint: { enabled: boolean; model: string; strictness: "relaxed" | "normal" | "strict" };
  /** Pause Spotify and Music while listening. */
  pauseMusic: boolean;
  hotkey: string;
  /** More shortcuts that do the same as `hotkey`. */
  extraHotkeys: string[];
  outlook: { mode: "auto" | "applescript" | "computer-use" };
  /** Copilot model ids per kind of task, in order of preference (the first one your plan offers is used). */
  copilot: { models: Record<"light" | "standard" | "complex", string[]> };
  claudeCode: { maxConcurrent: number; maxBudgetUsd: number; maxTurns: number };
  computerUse: {
    maxSteps: number;
    screenshotWidth: number;
    /** Which screen to work on: "auto" (an external monitor if connected), "main", "external", or a display index. */
    display: "auto" | "main" | "external" | number;
    /** Screen-control tasks that start without an approval card, e.g. "outlook-read" (reading Outlook). Sending always asks. */
    autoApprove: string[];
  };
  finance: { currency: string; categories: { expense: string[]; income: string[]; investment: string[] } };
  idleResetMinutes: number;
  /** Say short progress updates ("Searching Azure DevOps.") while working on a spoken request. */
  narrateProgress: boolean;
  /** Panel hides itself after this many seconds without activity once Claude is idle. */
  panel: { autoHideSeconds: number };
}

export interface RepoEntry {
  path: string;
  defaultBranch?: string;
  platform?: "github" | "azure";
  /** Jira project keys / ADO area paths whose tickets live in this repo */
  projects?: string[];
  testCommand?: string;
  lintCommand?: string;
  frontend?: boolean;
}

export interface McpServerConfig {
  command: string;
  args?: string[];
  /** env values may reference secrets as "secret:NAME" */
  env?: Record<string, string>;
  enabled?: boolean;
  /** Regexes (matched against the tool name) that are always treated as read-only */
  readOnlyPatterns?: string[];
}

function templateDir(): string {
  // In dev and packaged builds the templates sit next to package.json.
  return path.join(app.getAppPath(), "config");
}

export function ensureConfig(): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  for (const f of ["settings.json", "repos.yaml", "mcp.json"]) {
    const dest = path.join(CONFIG_DIR, f);
    const src = path.join(templateDir(), f);
    if (!fs.existsSync(dest) && fs.existsSync(src)) fs.copyFileSync(src, dest);
  }
}

function deepMerge<T>(base: T, over: unknown): T {
  if (typeof base !== "object" || base === null || Array.isArray(base)) return (over ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  if (over && typeof over === "object") {
    for (const [k, v] of Object.entries(over)) out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

let cachedSettings: Settings | null = null;
export function loadSettings(): Settings {
  if (cachedSettings) return cachedSettings;
  const defaults = JSON.parse(fs.readFileSync(path.join(templateDir(), "settings.json"), "utf8")) as Settings;
  let user: unknown = {};
  try {
    user = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, "settings.json"), "utf8"));
  } catch {
    /* first run */
  }
  cachedSettings = deepMerge(defaults, user);
  return cachedSettings;
}

export function loadRepos(): Record<string, RepoEntry> {
  try {
    const doc = YAML.parse(fs.readFileSync(path.join(CONFIG_DIR, "repos.yaml"), "utf8")) as { repos?: Record<string, RepoEntry> };
    const repos = doc?.repos ?? {};
    for (const r of Object.values(repos)) r.path = r.path.replace(/^~(?=\/)/, os.homedir());
    return repos;
  } catch {
    return {};
  }
}

export function saveRepo(name: string, entry: RepoEntry): void {
  const file = path.join(CONFIG_DIR, "repos.yaml");
  let doc: { repos: Record<string, RepoEntry> } = { repos: {} };
  try {
    doc = (YAML.parse(fs.readFileSync(file, "utf8")) as typeof doc) ?? doc;
    doc.repos ??= {};
  } catch {
    /* new file */
  }
  doc.repos[name] = entry;
  fs.writeFileSync(file, YAML.stringify(doc));
}

export function loadMcpServers(): Record<string, McpServerConfig> {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, "mcp.json"), "utf8")) as { servers?: Record<string, McpServerConfig> };
    return doc.servers ?? {};
  } catch {
    return {};
  }
}

export function dataDir(): string {
  const d = path.join(CONFIG_DIR, "data");
  fs.mkdirSync(d, { recursive: true });
  return d;
}
