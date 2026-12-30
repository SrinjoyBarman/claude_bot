import { describe, expect, it } from "vitest";
import { currentSteps, dayLabel, modelLabel, nextListening, searchConversations, showListeningView, type Listening } from "../src/renderer/panelState";
import type { ChatItem, OrbState } from "../src/shared/types";

const follow = (...states: OrbState[]) => states.reduce<Listening>(nextListening, { orb: "idle", fresh: false });

describe("the large listening view", () => {
  it("opens for a new request and stays while it is transcribed", () => {
    expect(follow("listening").fresh).toBe(true);
    expect(follow("paused", "listening").fresh).toBe(true);
    expect(follow("error", "listening").fresh).toBe(true);
    expect(follow("listening", "listening", "transcribing").fresh).toBe(true);
    expect(follow("listening", "transcribing", "thinking").fresh).toBe(false);
  });

  it("stays away for follow-ups and spoken approvals", () => {
    expect(follow("thinking", "speaking", "listening").fresh).toBe(false);
    expect(follow("thinking", "listening", "transcribing").fresh).toBe(false);
    expect(follow("confirm", "listening", "listening").fresh).toBe(false);
  });

  it("never covers an approval or another view", () => {
    const l = follow("listening");
    expect(showListeningView(l, "chat", 0)).toBe(true);
    expect(showListeningView(l, "chat", 1)).toBe(false);
    expect(showListeningView(l, "settings", 0)).toBe(false);
  });
});

describe("steps of the current request", () => {
  const tool = (id: string): ChatItem => ({ id, kind: "tool", name: "gmail_search", status: "done", summary: "", ts: 0 });
  const user = (id: string): ChatItem => ({ id, kind: "user", text: "hi", ts: 0 });

  it("are the tools since the last user message", () => {
    expect(currentSteps([user("1"), tool("2"), user("3"), tool("4"), { id: "5", kind: "assistant", text: "ok", ts: 0 }, tool("6")]).map((t) => t.id)).toEqual(["4", "6"]);
    expect(currentSteps([tool("2"), user("3")])).toEqual([]);
    expect(currentSteps([])).toEqual([]);
  });
});

describe("labels and search", () => {
  it("names the model", () => {
    expect(modelLabel("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(modelLabel("claude-sonnet-4-5-20250929")).toBe("Claude Sonnet 4.5");
    expect(modelLabel("claude-sonnet-4-20250514")).toBe("Claude Sonnet 4");
    expect(modelLabel("something-else")).toBe("something-else");
  });

  it("names the day", () => {
    const now = new Date(2026, 2, 1, 0, 30).getTime();
    expect(dayLabel(now, now)).toBe("Today");
    expect(dayLabel(new Date(2026, 1, 28, 23, 59).getTime(), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 1, 27, 12).getTime(), now)).toMatch(/27/);
  });

  it("finds conversations by any words in the title", () => {
    const list = ["Any new emails?", "Assign coding tasks"].map((title, i) => ({ id: String(i), title, startedAt: 0, updatedAt: 0, count: 1 }));
    expect(searchConversations(list, "  ").length).toBe(2);
    expect(searchConversations(list, "TASKS assign").map((c) => c.id)).toEqual(["1"]);
    expect(searchConversations(list, "calendar")).toEqual([]);
  });
});
