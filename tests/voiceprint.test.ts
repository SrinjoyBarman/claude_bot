import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DIR } from "../src/main/config";
import { ConfirmGate } from "../src/main/agent/confirm";
import { VoiceController } from "../src/main/voice/controller";
import { MediaPauser } from "../src/main/voice/media";
import { Voiceprint, trimSilence } from "../src/main/voice/voiceprint";

const FRAME_MS = 32;
const level = (amp: number) => new Int16Array(512).fill(amp);
const user = level(9000);
const song = level(4000);
const quiet = level(20);

/** Fake model: the user's voice is the loud one. Mixed windows count as the user if a third of them is loud. */
const embed = (s: Float32Array) => {
  const loud = s.filter((x) => x > 0.2).length / s.length;
  return Float32Array.from(loud > 0.3 ? [1, 0] : [0, 1]);
};
const print = () => new Voiceprint(embed, { mean: [1, 0], threshold: 0.5 });
const settings = {
  vad: { silenceMs: 3000, maxRecordMs: 60_000, noSpeechTimeoutMs: 8000 },
  whisper: { binary: "whisper-cli", model: "m", wakeModel: "w" },
  wake: { mode: "whisper", word: "Claude", aliases: [], requireGreeting: true, greetings: ["hey"], porcupineKeywordPath: "", sensitivity: 0.5 },
} as never;
const LOG = path.join(CONFIG_DIR, "logs", "voice.log");

function setup(text: string, voice: Voiceprint | null = print()) {
  vi.useFakeTimers({ toFake: ["Date"] });
  const c = new VoiceController(settings, () => undefined);
  c.wakeMode = "whisper";
  c.voiceprint = voice;
  const sent: Int16Array[] = [];
  const transcribe = vi.fn(async (a: Int16Array, o?: { model?: string }) => (o?.model || sent.push(a), text));
  (c as unknown as { stt: unknown }).stt = { transcribe };
  const ev = { commands: [] as [string, boolean][], wake: 0, noSpeech: [] as boolean[] };
  c.on("command", (t: string, _tag: string | null, trusted: boolean) => ev.commands.push([t, trusted]));
  c.on("wake", () => ev.wake++);
  c.on("no-speech", (_t: string | null, others: boolean) => ev.noSpeech.push(others));
  const feed = async (frame: Int16Array, seconds: number) => {
    for (let i = 0; i < (seconds * 1000) / FRAME_MS; i++) {
      vi.setSystemTime(Date.now() + FRAME_MS);
      c.pushFrame(frame);
      await Promise.resolve();
    }
  };
  return { c, ev, sent, feed, transcribe };
}

beforeEach(() => fs.rmSync(LOG, { force: true }));
afterEach(() => vi.useRealTimers());

describe("listening to the user's voice only", () => {
  it("a song on its own is never a request", async () => {
    const { c, ev, sent, feed } = setup("la la la");
    c.listenNow();
    await feed(song, 9);
    expect(ev.noSpeech).toEqual([true]);
    expect(sent).toHaveLength(0);
    expect(c.recording).toBe(false);
  });

  it("ends when the user stops, though the song plays on, and sends only the user's part", async () => {
    const { c, ev, sent, feed } = setup("check my emails");
    c.listenNow();
    await feed(song, 4);
    await feed(user, 3);
    await feed(song, 5);
    await vi.waitFor(() => expect(ev.commands).toEqual([["check my emails", true]]));
    const seconds = sent[0].length / 16_000;
    expect(seconds).toBeGreaterThanOrEqual(3);
    expect(seconds).toBeLessThan(6); // of 10 or more recorded
    expect(sent[0].filter((x) => x === 9000).length).toBeGreaterThanOrEqual(3 * 16_000 - 1024);
  });

  it("a short pause in the middle doesn't end the request or lose words", async () => {
    const { c, ev, sent, feed } = setup("add 500 for lunch");
    c.listenNow();
    await feed(user, 2);
    await feed(quiet, 2);
    await feed(user, 2);
    expect(ev.commands).toEqual([]);
    await feed(quiet, 4);
    await vi.waitFor(() => expect(ev.commands).toHaveLength(1));
    expect(sent[0].filter((x) => x === 9000).length).toBeGreaterThanOrEqual(4 * 16_000 - 1024);
  });

  it("pressing the shortcut again sends everything, but marks it as not the user's voice", async () => {
    const { c, ev, sent, feed } = setup("yes");
    c.listenNow();
    await feed(song, 2);
    c.finishNow();
    await vi.waitFor(() => expect(ev.commands).toEqual([["yes", false]]));
    expect(sent[0].length).toBeGreaterThan(1.9 * 16_000);
  });

  it('"Hey Claude" wakes for the user only', async () => {
    const other = setup("Hey Claude.");
    await other.feed(quiet, 1);
    await other.feed(song, 1);
    await other.feed(quiet, 1);
    await vi.waitFor(() => expect(other.transcribe).toHaveBeenCalled());
    await other.feed(quiet, 0.2);
    expect(other.ev.wake).toBe(0);

    const mine = setup("Hey Claude.");
    await mine.feed(quiet, 1);
    await mine.feed(user, 1);
    await mine.feed(quiet, 1);
    await vi.waitFor(() => expect(mine.ev.wake).toBe(1));
  });

  it("without a saved voice, listens to everyone as before", async () => {
    const { c, ev, feed } = setup("hello there", null);
    await feed(quiet, 1);
    c.listenNow();
    await feed(song, 2);
    await feed(quiet, 4);
    await vi.waitFor(() => expect(ev.commands).toEqual([["hello there", true]]));
  });
});

describe("approvals", () => {
  it('a "yes" in another voice never approves; "no" still rejects', async () => {
    const gate = new ConfirmGate({ emit: () => undefined } as never);
    const unclear = vi.fn();
    gate.hooks = { onAsk: () => undefined, onUnclear: unclear, onSettled: () => undefined };
    const first = gate.ask("Send email", "", "gmail_send");
    gate.answer("yes, go ahead", true, false);
    expect(unclear).toHaveBeenCalledOnce();
    expect(gate.hasPending).toBe(true);
    gate.answer("yes, go ahead", true, true);
    expect(await first).toEqual({ decision: "approve" });
    const second = gate.ask("Send email", "", "gmail_send");
    gate.answer("no", true, false);
    expect(await second).toEqual({ decision: "reject" });
  });
});

describe("pause and log", () => {
  it("stays paused after a shortcut request", async () => {
    const { c, ev, feed, transcribe } = setup("check my emails");
    c.setPaused(true);
    c.listenNow();
    expect(c.recording).toBe(true);
    await feed(user, 2);
    await feed(quiet, 4);
    await vi.waitFor(() => expect(ev.commands).toHaveLength(1));
    await vi.waitFor(() => expect(c.capturing).toBe(false));
    expect(c.paused).toBe(true);
    transcribe.mockClear();
    await feed(user, 5);
    await feed(quiet, 1);
    expect(transcribe).not.toHaveBeenCalled();
    c.listenNow();
    c.cancelListening();
    expect(c.paused).toBe(true);
  });

  it("never writes down speech that wasn't for the assistant", async () => {
    const { ev, feed, transcribe } = setup("my private phone call");
    await feed(quiet, 1);
    await feed(user, 6);
    await feed(quiet, 1);
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled());
    await feed(quiet, 0.2);
    expect(ev.wake).toBe(0);
    const log = fs.readFileSync(LOG, "utf8");
    expect(log).toContain("4 words → no wake word");
    expect(log).not.toContain("private");
  });
});

describe("learning a voice", () => {
  const seconds = (f: Int16Array, s: number) => Int16Array.from({ length: s * 16_000 }, () => f[0]);
  const join = (...parts: Int16Array[]) => Int16Array.from(parts.flatMap((p) => Array.from(p)));

  it("accepts a clear recording", () => {
    const saved = Voiceprint.learn(embed, seconds(user, 20));
    expect(saved.threshold).toBe(0.5);
    expect(new Voiceprint(embed, saved).isUser(seconds(user, 1), "start")).toBe(true);
    expect(new Voiceprint(embed, saved).isUser(seconds(song, 1), "short")).toBe(false);
  });
  it("rejects silence, and more than one voice", () => {
    expect(() => Voiceprint.learn(embed, seconds(quiet, 20))).toThrow(/enough speech/);
    expect(() => Voiceprint.learn(embed, join(seconds(user, 12), seconds(song, 10)))).toThrow(/more than one voice/);
  });
  it("cuts silence off the ends", () => {
    expect(trimSilence(join(seconds(quiet, 1), seconds(user, 1), seconds(quiet, 1))).length).toBeLessThan(17_100);
    expect(trimSilence(seconds(quiet, 1)).length).toBe(0);
  });
});

describe("pausing music", () => {
  const player = (state: Record<string, "playing" | "paused" | "closed">) => {
    const run = vi.fn(async (cmd: string, args: string[]) => {
      const ok = (stdout = "") => ({ stdout, stderr: "", code: 0 });
      if (cmd === "pgrep") return { ...ok(), code: state[args[1]] === "closed" ? 1 : 0 };
      const name = /application "(\w+)"/.exec(args[1])![1];
      if (state[name] === "closed") throw new Error(`would have opened ${name}`);
      if (args[1].includes("then play")) state[name] = "playing";
      else if (state[name] === "playing") return (state[name] = "paused"), ok("paused\n");
      return ok();
    });
    return { m: new MediaPauser(() => undefined, run), state };
  };

  it("resumes only what it paused, and never opens a closed app", async () => {
    const { m, state } = player({ Spotify: "playing", Music: "closed" });
    await m.pause();
    expect(state).toEqual({ Spotify: "paused", Music: "closed" });
    await m.resume();
    expect(state).toEqual({ Spotify: "playing", Music: "closed" });
  });
  it("leaves music the user had paused alone", async () => {
    const { m, state } = player({ Spotify: "paused", Music: "closed" });
    await m.pause();
    await m.resume();
    expect(state.Spotify).toBe("paused");
  });
  it("resumes even if listening ended while it was still pausing", async () => {
    const { m, state } = player({ Spotify: "playing", Music: "closed" });
    void m.pause();
    await m.resume();
    expect(state.Spotify).toBe("playing");
  });
});
