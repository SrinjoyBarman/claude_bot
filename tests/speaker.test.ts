import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const said: { text: string; end: () => void }[] = [];
vi.mock("node:child_process", () => ({
  spawn: (_cmd: string, args: string[]) => {
    const p = Object.assign(new EventEmitter(), { kill: () => p.emit("exit") });
    said.push({ text: args[args.length - 1], end: () => p.emit("exit") });
    return p;
  },
}));
const { Speaker } = await import("../src/main/voice/tts");
const tick = () => new Promise((r) => setTimeout(r, 0));
const long = Array.from({ length: 20 }, (_, i) => `This is sentence number ${i} of quite a long reply, all right.`).join(" ");

describe("reading a long reply aloud", () => {
  beforeEach(() => void (said.length = 0));

  it("reads it to the end and stays 'speaking' until then", async () => {
    const s = new Speaker("");
    let finished = false;
    void s.speak(long).then(() => (finished = true));
    for (let i = 0; i < said.length; i++) {
      expect(s.speaking).toBe(true);
      expect(finished).toBe(false);
      said[i].end();
      await tick();
    }
    expect(finished).toBe(true);
    expect(s.speaking).toBe(false);
    expect(said.map((x) => x.text).join(" ")).toBe(long);
  });

  it("stops for good when stopped", async () => {
    const s = new Speaker("");
    const p = s.speak(long);
    s.stop();
    await p;
    expect(said).toHaveLength(1);
    expect(s.speaking).toBe(false);
  });

  it("is replaced by a newer phrase", async () => {
    const s = new Speaker("");
    const first = s.speak(long);
    const second = s.speak("New answer.");
    await first;
    expect(said.map((x) => x.text).slice(1)).toEqual(["New answer."]);
    expect(s.speaking).toBe(true);
    said[1].end();
    await second;
    expect(s.speaking).toBe(false);
  });
});
