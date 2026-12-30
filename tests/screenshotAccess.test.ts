import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALLOW_MS, ScreenshotAccess } from "../src/main/screenshotAccess";

describe("screenshots of the panel", () => {
  let until: number | null;
  let s: ScreenshotAccess;
  beforeEach(() => {
    vi.useFakeTimers();
    until = null;
    s = new ScreenshotAccess((u) => (until = u));
  });
  afterEach(() => vi.useRealTimers());

  it("are allowed for five minutes, then hidden again", () => {
    expect(s.allowed).toBe(false);
    s.allow();
    expect(until).toBe(Date.now() + ALLOW_MS);
    vi.advanceTimersByTime(ALLOW_MS - 1);
    expect(s.allowed).toBe(true);
    vi.advanceTimersByTime(1);
    expect(s.allowed).toBe(false);
    expect(until).toBeNull();
  });

  it("allowing again starts the five minutes again, and hiding works straight away", () => {
    s.allow();
    vi.advanceTimersByTime(ALLOW_MS - 1000);
    s.allow();
    vi.advanceTimersByTime(ALLOW_MS - 1000);
    expect(s.allowed).toBe(true);
    s.hide();
    expect(until).toBeNull();
  });

  it("are hidden as soon as Claude controls the screen, and can't be allowed until it's done", async () => {
    s.allow();
    await s.whileControlling(async () => {
      expect(until).toBeNull();
      expect(() => s.allow()).toThrow(/using your screen/);
    });
    s.allow();
    expect(s.allowed).toBe(true);
  });

  it("can be allowed again after screen control fails", async () => {
    await expect(s.whileControlling(async () => Promise.reject(new Error("failed")))).rejects.toThrow("failed");
    s.allow();
    expect(s.allowed).toBe(true);
  });
});
