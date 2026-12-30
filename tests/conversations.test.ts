import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationStore, titleFrom } from "../src/main/agent/conversations";

const dirs: string[] = [];
const store = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "conv-"));
  dirs.push(d);
  return { s: new ConversationStore(d), d };
};
afterEach(() => {
  vi.useRealTimers();
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

describe("ConversationStore", () => {
  it("does not save a conversation with no user message", () => {
    const { s, d } = store();
    s.onItem({ id: "e", kind: "error", text: "Voice: mic", ts: 1 });
    s.flush();
    expect(fs.readdirSync(d)).toEqual([]);
    expect(s.list()).toEqual([]);
  });

  it("saves items, streamed text and API history, and lists newest first", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { s } = store();
    s.onItem({ id: "u1", kind: "user", text: "add 2000 rupees for groceries", ts: 1 });
    s.onItem({ id: "a1", kind: "assistant", text: "", ts: 2, streaming: true });
    s.onDelta("a1", "Added ");
    s.onDelta("a1", "₹2,000.");
    s.setMessages([{ role: "user", content: "x" }, { role: "assistant", content: [{ type: "text", text: "Added" }] }]);
    const first = s.currentId;
    s.flush();
    vi.setSystemTime(Date.now() + 5000); // the second conversation is clearly newer
    s.start();
    s.onItem({ id: "u2", kind: "user", text: "check my emails", ts: 3 });
    s.flush();

    const list = s.list();
    expect(list.map((c) => c.title)).toEqual(["check my emails", "add 2000 rupees for groceries"]);
    const old = s.get(first)!;
    expect(old.items[1]).toMatchObject({ kind: "assistant", text: "Added ₹2,000.", streaming: false });
    expect(old.messages).toHaveLength(2);
    expect(old.count).toBe(1);
  });

  it("resumes a saved conversation and keeps appending to it", () => {
    const { s, d } = store();
    s.onItem({ id: "u1", kind: "user", text: "first", ts: 1 });
    const id = s.currentId;
    s.start();
    expect(s.resume(id)?.items).toHaveLength(1);
    s.onItem({ id: "u2", kind: "user", text: "second", ts: 2 });
    s.flush();
    expect(fs.readdirSync(d)).toHaveLength(1);
    expect(new ConversationStore(d).get(id)!.items.map((i) => i.id)).toEqual(["u1", "u2"]);
  });

  it("deletes, and rejects ids that could escape the folder", () => {
    const { s } = store();
    s.onItem({ id: "u1", kind: "user", text: "hello", ts: 1 });
    const id = s.currentId;
    s.start();
    expect(s.get("../../etc/passwd")).toBeNull();
    s.delete(id);
    expect(s.list()).toEqual([]);
  });

  it("titles from the first message", () => {
    expect(titleFrom("check   my emails  (queued)")).toBe("check my emails");
    expect(titleFrom("x".repeat(80))).toHaveLength(58);
  });
});
