import fs from "node:fs";
import path from "node:path";
import type { ChatItem, ConversationMeta } from "../../shared/types.js";
import { newId } from "../util.js";

export interface Conversation extends ConversationMeta {
  items: ChatItem[];
  /** The Messages API history, so the conversation can be continued later. Replayed unchanged. */
  messages: unknown[];
}

const MAX_ITEMS = 400;

/**
 * Saves every conversation as one JSON file in <dataDir>/conversations, so the panel can list,
 * show and continue earlier ones. A conversation is written only once it has a user message.
 */
export class ConversationStore {
  private current: Conversation;
  private timer: NodeJS.Timeout | null = null;

  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.current = this.blank();
  }

  get currentId(): string {
    return this.current.id;
  }

  /** Begin a new, empty conversation (the previous one is already on disk). */
  start(): void {
    this.flush();
    this.current = this.blank();
  }

  /** Make a saved conversation the current one again. */
  resume(id: string): Conversation | null {
    const conv = this.get(id);
    if (!conv) return null;
    this.flush();
    this.current = conv;
    return conv;
  }

  onItem(item: ChatItem): void {
    const items = this.current.items;
    const i = items.findIndex((p) => p.id === item.id);
    if (i >= 0) items[i] = item;
    else {
      items.push(item);
      if (items.length > MAX_ITEMS) items.splice(0, items.length - MAX_ITEMS);
    }
    if (item.kind === "user" && !this.current.title) this.current.title = titleFrom(item.text);
    this.touch();
  }

  onDelta(id: string, delta: string): void {
    const it = this.current.items.find((p) => p.id === id);
    if (it && it.kind === "assistant") {
      it.text += delta;
      this.touch();
    }
  }

  setMessages(messages: unknown[]): void {
    this.current.messages = messages;
    this.touch();
  }

  list(limit = 100): ConversationMeta[] {
    const out: ConversationMeta[] = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      const c = this.read(path.join(this.dir, f));
      if (c) out.push({ id: c.id, title: c.title, startedAt: c.startedAt, updatedAt: c.updatedAt, count: c.count });
    }
    if (this.current.title && !out.some((m) => m.id === this.current.id)) out.push(meta(this.current));
    return out.sort((a, b) => b.updatedAt - a.updatedAt || b.startedAt - a.startedAt).slice(0, limit);
  }

  get(id: string): Conversation | null {
    if (id === this.current.id) return this.current;
    if (!/^[\w-]+$/.test(id)) return null;
    return this.read(path.join(this.dir, `${id}.json`));
  }

  delete(id: string): void {
    if (!/^[\w-]+$/.test(id)) return;
    if (id === this.current.id) this.current = this.blank();
    fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
  }

  /** Write the current conversation now (also called on quit). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const c = this.current;
    if (!c.title) return; // nothing the user said yet
    c.count = c.items.filter((i) => i.kind === "user").length;
    const items = c.items.map((i) => (i.kind === "assistant" && i.streaming ? { ...i, streaming: false } : i));
    const file = path.join(this.dir, `${c.id}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...c, items }));
    fs.renameSync(tmp, file);
  }

  private touch(): void {
    this.current.updatedAt = Date.now();
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 800);
  }

  private read(file: string): Conversation | null {
    try {
      const c = JSON.parse(fs.readFileSync(file, "utf8")) as Conversation;
      return c && c.id && Array.isArray(c.items) ? c : null;
    } catch {
      return null;
    }
  }

  private blank(): Conversation {
    const now = Date.now();
    return { id: `${new Date(now).toISOString().slice(0, 10)}-${newId()}`.replace(/[^\w-]/g, ""), title: "", startedAt: now, updatedAt: now, count: 0, items: [], messages: [] };
  }
}

function meta(c: Conversation): ConversationMeta {
  return { id: c.id, title: c.title, startedAt: c.startedAt, updatedAt: c.updatedAt, count: c.items.filter((i) => i.kind === "user").length };
}

export function titleFrom(text: string): string {
  const t = text.replace(/\s*\(queued\)\s*$/, "").replace(/\s+/g, " ").trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t || "Conversation";
}
