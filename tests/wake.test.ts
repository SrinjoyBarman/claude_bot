import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceController } from "../src/main/voice/controller";

process.env.CLAUDE_BOT_HOME ??= "/tmp/claude-bot-test-home";

const settings = {
  vad: { silenceMs: 3000, maxRecordMs: 60_000, noSpeechTimeoutMs: 8000 },
  whisper: { binary: "whisper-cli", model: "m", wakeModel: "w" },
  wake: { mode: "whisper", word: "Slate", aliases: [], porcupineKeywordPath: "", sensitivity: 0.5 },
} as never;

const FRAME_MS = 32;
const tone = (amp: number) => Int16Array.from({ length: 512 }, (_, i) => Math.round(Math.sin(i / 3) * amp));
const speech = tone(8000);
const quiet = tone(20);

afterEach(() => vi.useRealTimers());

describe("whisper wake word", () => {
  it('keeps "Slate… <pause> check my emails" when the command is spoken while the wake word is being checked', async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = new VoiceController(settings, () => undefined);
    c.wakeMode = "whisper";
    const heard: Int16Array[] = [];
    let release!: (t: string) => void;
    (c as unknown as { stt: unknown }).stt = {
      // First call: the wake check, which stays busy until we release it. Second: the command.
      transcribe: vi.fn((audio: Int16Array) => {
        heard.push(audio);
        return heard.length === 1 ? new Promise<string>((r) => (release = r)) : Promise.resolve("check my emails");
      }),
    };
    const commands: string[] = [];
    c.on("command", (t: string) => commands.push(t));
    const feed = (frame: Int16Array, n: number) => {
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + FRAME_MS);
        c.pushFrame(frame);
      }
    };

    feed(quiet, 20);
    feed(speech, 15); // "Slate"
    feed(quiet, 25); // pause → segment goes to whisper (busy from here)
    feed(speech, 40); // "check my emails" — spoken while the wake check is still running
    feed(quiet, 5);
    release("Slate.");
    await Promise.resolve();
    await Promise.resolve();
    feed(quiet, 110); // silence → command ends
    await vi.waitFor(() => expect(commands).toEqual(["check my emails"]));
    // The command audio includes the speech captured during the wake check.
    const cmd = heard[1];
    expect(cmd.length).toBeGreaterThanOrEqual(40 * 512);
  });

  it("does not cut off a long command at a short pause mid-sentence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = new VoiceController(settings, () => undefined);
    c.wakeMode = "whisper";
    const heard: Int16Array[] = [];
    (c as unknown as { stt: unknown }).stt = {
      transcribe: vi.fn(async (audio: Int16Array) => {
        heard.push(audio);
        return heard.length === 1 ? "Slate, I spent 2000 rupees" : "Slate, I spent 2000 rupees on groceries and 450 on Swiggy yesterday.";
      }),
    };
    const commands: string[] = [];
    c.on("command", (t: string) => commands.push(t));
    const feed = async (frame: Int16Array, n: number) => {
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + FRAME_MS);
        c.pushFrame(frame);
        await Promise.resolve();
      }
    };
    await feed(quiet, 20);
    await feed(speech, 60); // "Slate, I spent 2000 rupees"
    await feed(quiet, 25); // 0.8 s breath — the wake check ends its segment here
    await feed(speech, 90); // "…on groceries and 450 on Swiggy yesterday."
    await feed(quiet, 75); // 2.4 s pause to think: still listening
    expect(commands).toEqual([]);
    await feed(quiet, 40); // > 3 s of silence: done
    await vi.waitFor(() => expect(commands).toEqual(["I spent 2000 rupees on groceries and 450 on Swiggy yesterday."]));
    expect(heard[1].length).toBeGreaterThanOrEqual((60 + 90) * 512); // both halves were transcribed together
  });

  const setup = (texts: string[]) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = new VoiceController(settings, () => undefined);
    c.wakeMode = "whisper";
    let n = 0;
    (c as unknown as { stt: unknown }).stt = { transcribe: vi.fn(async () => texts[Math.min(n++, texts.length - 1)]) };
    const commands: string[] = [];
    c.on("command", (t: string) => commands.push(t));
    const feed = async (frame: Int16Array | (() => Int16Array), count: number) => {
      for (let i = 0; i < count; i++) {
        vi.setSystemTime(Date.now() + FRAME_MS);
        c.pushFrame(typeof frame === "function" ? frame() : frame);
        await Promise.resolve();
      }
    };
    return { c, commands, feed };
  };
  // Other people talking nearby: speech-level sound that never pauses for long.
  let k = 0;
  const chatter = () => tone([2300, 3400, 1500, 2800][k++ % 4]);

  it("ends the command when the user stops, even though people nearby keep talking", async () => {
    const { commands, feed } = setup(["Slate, what did I spend on food?", "Slate, what did I spend on food?"]);
    await feed(chatter, 150);
    await feed(speech, 50); // the user, close to the mic
    await feed(chatter, 40); // their wake check runs; the user keeps quiet; chatter goes on
    await feed(chatter, 120); // > 3 s with nothing at the user's level
    await vi.waitFor(() => expect(commands).toEqual(["what did I spend on food?"]));
  });

  it("⌥Space / Send finishes the command straight away", async () => {
    const { c, commands, feed } = setup(["Slate.", "add 500 for lunch"]);
    await feed(quiet, 20);
    await feed(speech, 15);
    await feed(quiet, 25);
    await feed(quiet, 2);
    await feed(speech, 30);
    expect(c.recording).toBe(true);
    c.finishNow();
    await vi.waitFor(() => expect(commands).toEqual(["add 500 for lunch"]));
  });

  it("in a quiet room, a voice that trails off is not taken as the end", async () => {
    const { commands, feed } = setup(["Slate, remind me", "Slate, remind me to call the bank tomorrow morning"]);
    await feed(quiet, 40);
    await feed(speech, 60); // "Slate, remind me" — loud
    await feed(quiet, 20); // brief pause: the wake check runs and command listening starts
    await feed(tone(1800), 120); // "…to call the bank tomorrow morning" — much quieter (~0.04), 3.8 s, live
    expect(commands).toEqual([]);
    await feed(quiet, 110);
    await vi.waitFor(() => expect(commands).toEqual(["remind me to call the bank tomorrow morning"]));
  });
});

describe("follow-up and misheard wake word", () => {
  const setup = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = new VoiceController({ ...(settings as object), wake: { mode: "whisper", word: "Claude", aliases: [], loneAliases: ["lord", "god"], porcupineKeywordPath: "", sensitivity: 0.5 } } as never, () => undefined);
    c.wakeMode = "whisper";
    const feed = (frame: Int16Array, n: number) => {
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + FRAME_MS);
        c.pushFrame(frame);
      }
    };
    return { c, feed };
  };

  it("a follow-up window gives up after its own (shorter) wait and goes back to the wake word", () => {
    const { c, feed } = setup();
    let gaveUp = false;
    c.on("no-speech", () => (gaveUp = true));
    c.listenNow({ noSpeechMs: 2000 });
    feed(quiet, 50); // 1.6 s
    expect(gaveUp).toBe(false);
    feed(quiet, 20); // 2.2 s
    expect(gaveUp).toBe(true);
    expect(c.recording).toBe(false);
  });

  it('wakes on "Lord." (a misheard "Claude") said on its own, then takes the command', async () => {
    const { c, feed } = setup();
    // Wake checks pass a model; the final command transcription uses the default one.
    let wakeChecks = 0;
    (c as unknown as { stt: unknown }).stt = {
      transcribe: vi.fn((_a: Int16Array, o?: { model?: string }) => Promise.resolve(o?.model ? (wakeChecks++ === 0 ? "Lord." : "check my emails") : "Check my emails.")),
    };
    let woke = false;
    const commands: string[] = [];
    c.on("wake", () => (woke = true));
    c.on("command", (t: string) => commands.push(t));
    feed(quiet, 20);
    feed(speech, 15);
    feed(quiet, 25);
    await vi.waitFor(() => expect(woke).toBe(true));
    feed(speech, 40);
    feed(quiet, 110);
    await vi.waitFor(() => expect(commands).toEqual(["Check my emails."]));
  });
});

describe("stop while speaking", () => {
  it('emits "stop" (and never "wake") for a stop word heard while speaking', async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = new VoiceController(settings, () => undefined);
    c.wakeMode = "whisper";
    (c as unknown as { stt: unknown }).stt = { transcribe: vi.fn(() => Promise.resolve("Slate, stop.")) };
    let stopped = false;
    let woke = false;
    c.on("stop", () => (stopped = true));
    c.on("wake", () => (woke = true));
    c.suppressWake = true;
    c.speakingText = "You have three pending items.";
    for (const [f, n] of [[quiet, 20], [speech, 15], [quiet, 25]] as const)
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + FRAME_MS);
        c.pushFrame(f);
      }
    await vi.waitFor(() => expect(stopped).toBe(true));
    expect(woke).toBe(false);
    expect(c.recording).toBe(false);
  });
});

describe('"stop" outside speaking', () => {
  const setup = (heard: string[]) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = new VoiceController(settings, () => undefined);
    c.wakeMode = "whisper";
    (c as unknown as { stt: unknown }).stt = { transcribe: vi.fn(() => Promise.resolve(heard.shift() ?? "")) };
    const ev = { stop: 0, wake: 0, commands: [] as string[] };
    c.on("stop", () => ev.stop++);
    c.on("wake", () => ev.wake++);
    c.on("command", (t: string) => ev.commands.push(t));
    const feed = (frame: Int16Array, n: number) => {
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + FRAME_MS);
        c.pushFrame(frame);
      }
    };
    return { c, ev, feed };
  };

  it("while it works on an answer, a heard \"Stop.\" stops it", async () => {
    const { c, ev, feed } = setup(["Stop."]);
    c.busy = true;
    feed(quiet, 20);
    feed(speech, 15);
    feed(quiet, 25);
    await vi.waitFor(() => expect(ev.stop).toBe(1));
    expect(ev.wake).toBe(0);
  });

  it('when idle, "Stop." does nothing', async () => {
    const { c, ev, feed } = setup(["Stop.", "Stop."]);
    feed(quiet, 20);
    feed(speech, 15);
    feed(quiet, 25);
    await vi.waitFor(() => expect((c as unknown as { stt: { transcribe: { mock: { calls: unknown[] } } } }).stt.transcribe.mock.calls.length).toBe(2));
    await Promise.resolve();
    expect(ev.stop).toBe(0);
    expect(ev.wake).toBe(0);
  });

  it('while listening, "Claude, stop" stops right after the short pause, not after the 3 s one', async () => {
    const { c, ev, feed } = setup(["Slate, stop."]);
    feed(quiet, 20); // the room before the hotkey
    c.listenNow();
    feed(quiet, 10);
    feed(speech, 30);
    feed(quiet, 20); // 0.64 s pause: well short of vad.silenceMs (3 s)
    await vi.waitFor(() => expect(ev.stop).toBe(1));
    expect(c.recording).toBe(false);
    feed(quiet, 110);
    await Promise.resolve();
    expect(ev.commands).toEqual([]);
  });

  it('while listening, "stop the build pipeline" is a request, not a stop', async () => {
    const { c, ev, feed } = setup(["stop the build pipeline", "Stop the build pipeline."]);
    feed(quiet, 20);
    c.listenNow();
    feed(quiet, 10);
    feed(speech, 40);
    feed(quiet, 20);
    await Promise.resolve();
    await Promise.resolve();
    expect(c.recording).toBe(true); // still listening
    feed(quiet, 100);
    await vi.waitFor(() => expect(ev.commands).toEqual(["Stop the build pipeline."]));
    expect(ev.stop).toBe(0);
  });
});
