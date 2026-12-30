import { describe, expect, it } from "vitest";
import { cleanTranscript, stripWakeWord, wakeMatcher } from "../src/main/voice/stt";
import { speechChunks, toSpeech } from "../src/main/voice/tts";
import { EnergyVad } from "../src/main/voice/vad";

describe("wake word", () => {
  const slate = wakeMatcher("Slate", ["slade", "slait", "slayte", "sleight", "slayed", "slates"]);
  it.each([
    ["Slate, check my emails", "check my emails"],
    ["Hey Slate check my emails.", "check my emails."],
    ["Sleight, add 2000 rupees", "add 2000 rupees"],
    ["Slade, how much have I spent this month?", "how much have I spent this month?"],
    ["slate.", ""],
    ["Slate, assign the frontend tasks to Claude", "assign the frontend tasks to Claude"],
  ])("%s", (input, rest) => expect(stripWakeWord(input, slate)).toBe(rest));
  it("ignores speech without the wake word", () => {
    expect(stripWakeWord("I was talking about the slate roof", slate)).toBeNull();
    expect(stripWakeWord("Claude, check my emails", slate)).toBeNull();
    expect(stripWakeWord("Slater called", slate)).toBeNull();
  });
  it("works for any configured word", () => expect(stripWakeWord("Hey Jarvis, what time is it?", wakeMatcher("Jarvis"))).toBe("what time is it?"));
  it("cleans whisper markers", () => expect(cleanTranscript(" [BLANK_AUDIO]  hello  (music) ")).toBe("hello"));
});

describe("wake word Doby", () => {
  const doby = wakeMatcher("Doby", ["dobby", "dobie", "dobi", "dobey", "dhobi", "dobbie", "adobe"]);
  it.each([
    ["dobi", ""],
    ["Hey Adobe!", ""],
    ["Adobe, check my emails.", "check my emails."],
    ["Adobe. Add 500 Rs. for launch.", "Add 500 Rs. for launch."],
    ["Dobby, how much have I spent this month?", "how much have I spent this month?"],
  ])("%s", (input, rest) => expect(stripWakeWord(input, doby)).toBe(rest));
  it("ignores other speech", () => {
    expect(stripWakeWord("we bought the adobe licence", doby)).toBeNull();
    expect(stripWakeWord("Slate, check my emails", doby)).toBeNull();
  });
});

describe("speech text", () => {
  it("strips markdown and keeps every sentence", () => {
    expect(toSpeech("**Added** ₹2,000 for `Groceries`. Second. Third. Fourth.")).toBe("Added rupees 2,000 for Groceries. Second. Third. Fourth.");
  });
  it("reads headings, lists and tables with pauses, and skips code", () => {
    expect(toSpeech("## Your actions\n\n1. **Ask** Priya\n- Pay ₹6.85 lakh\n\n---\n| Who | When |\n|---|:--|\n| Rahul | Friday |\n```\nrm x\n```\nSee https://a.co/b?c=1 now")).toBe(
      "Your actions. 1. Ask Priya. Pay rupees 6.85 lakh. Who, When. Rahul, Friday. See link now.",
    );
  });
  it("splits a long reply without losing or breaking anything", () => {
    const text = toSpeech(Array.from({ length: 30 }, (_, i) => `${i + 1}. Check the ₹6.85 lakh receipt number ${i + 1} with Rahul`).join("\n"));
    const chunks = speechChunks(text);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.join(" ")).toBe(text);
    for (const c of chunks) {
      expect(c.length).toBeLessThan(400);
      expect(c).toMatch(/^\d+\. Check .*Rahul\.$/);
    }
    expect(speechChunks("")).toEqual([]);
  });
});

describe("VAD", () => {
  const frame = (amp: number) => Int16Array.from({ length: 512 }, (_, i) => Math.round(Math.sin(i / 3) * amp));
  it("detects speech start and end", () => {
    const vad = new EnergyVad(300);
    let t = 0;
    const events: string[] = [];
    for (let i = 0; i < 20; i++) vad.push(frame(30), (t += 32));
    for (let i = 0; i < 20; i++) { const e = vad.push(frame(8000), (t += 32)); if (e) events.push(e); }
    for (let i = 0; i < 20; i++) { const e = vad.push(frame(30), (t += 32)); if (e) events.push(e); }
    expect(events).toEqual(["speech_start", "speech_end"]);
  });

  it("still notices the end of speech in a noisy room", () => {
    const vad = new EnergyVad(2000);
    let t = 0;
    const events: string[] = [];
    const push = (amp: number) => {
      const e = vad.push(frame(amp), (t += 32));
      if (e) events.push(e);
    };
    for (let i = 0; i < 150; i++) push(2300); // people talking in the background (~0.05 RMS)
    expect(events).toEqual([]);
    for (let w = 0; w < 40; w++) {
      for (let i = 0; i < 6; i++) push(11600); // a word
      for (let i = 0; i < 2; i++) push(2300); // gap between words
    }
    for (let i = 0; i < 100; i++) push(2300); // done talking; the room is still noisy
    expect(events).toEqual(["speech_start", "speech_end"]);
  });
});

describe("stop while speaking", async () => {
  const { heardStop, wakeMatcher } = await import("../src/main/voice/stt.js");
  const re = wakeMatcher("Claude", ["claud"]);
  const say = "You have three pending items in Azure DevOps.";
  it("hears the user's stop over its own voice", () => {
    expect(heardStop("Stop.", say, re)).toBe(true);
    expect(heardStop("three pending items, Claude stop", say, re)).toBe(true);
    expect(heardStop("in Azure DevOps. Stop it.", say, re)).toBe(true);
    expect(heardStop("okay, that's enough", "Here is your summary.", re)).toBe(true);
    expect(heardStop("Be quiet!", "Here is your summary.", re)).toBe(true);
  });
  it("ignores its own words and stop words used in a request", () => {
    expect(heardStop("You have three pending items", say, re)).toBe(false);
    expect(heardStop("then stop the build", "I'll stop the build when the tests pass.", re)).toBe(false);
    expect(heardStop("stop the build pipeline", say, re)).toBe(false);
    expect(heardStop("cancel my three o'clock", say, re)).toBe(false);
    expect(heardStop("(music)", "Here is your summary.", re)).toBe(false);
    expect(heardStop("stopwatch", "Here is your summary.", re)).toBe(false);
  });
});

describe("Claude wake word", async () => {
  const { wakeMatcher, stripWakeWord, isLoneWakeWord } = await import("../src/main/voice/stt.js");
  const re = wakeMatcher("Claude", ["claud", "clawed", "klaud", "clode", "cloud"]);
  it("wakes on Claude / Hey Claude and keeps the command", () => {
    expect(stripWakeWord("Claude, check my emails.", re)).toBe("check my emails.");
    expect(stripWakeWord("Hey Claude, what's today's date?", re)).toBe("what's today's date?");
    expect(stripWakeWord("Hey, Claude.", re)).toBe("");
    expect(stripWakeWord("Claud, add 500 rupees for lunch.", re)).toBe("add 500 rupees for lunch.");
  });
  it("ignores Claude mid-sentence and other words", () => {
    expect(stripWakeWord("give the frontend tickets to Claude", re)).toBeNull();
    expect(stripWakeWord("(clanging)", re)).toBeNull();
    expect(stripWakeWord("Close the door.", re)).toBeNull();
  });
  it("misheard Claude said on its own: only the listed words, alone or after hey", () => {
    const lone = ["lord", "god", "clod", "cloud", "clause", "fjord"];
    for (const t of ["Lord.", "Lord!", "God!", "Hey God!", "Hey, Lord.", "Cloud?", "Fjord"]) expect(isLoneWakeWord(t, lone), t).not.toBeNull();
    for (const t of ["Oh God", "Kabansu God", "So, God's continue to do that.", "Stop it for it. Finish. Lord!", "Hi, boy.", "Okay, do it.", "Doki?", "Toby?", "Close.", "Okay.", "iCloud 45.", "Hey", "(clapping)"])
      expect(isLoneWakeWord(t, lone), t).toBeNull();
  });
});

describe("stop command", async () => {
  const { isStopCommand, wakeMatcher } = await import("../src/main/voice/stt.js");
  const re = wakeMatcher("Claude", ["claud", "cloud"]);
  it("short stop phrases", () => {
    for (const t of ["Stop.", "Claude, stop.", "Hey Claude, stop it.", "Okay, stop!", "That's enough.", "Cancel.", "Stop listening.", "Shut up.", "Be quiet please", "Stop talking now."])
      expect(isStopCommand(t, re), t).toBe(true);
  });
  it('a misheard wake word before "stop"', () => {
    expect(isStopCommand("Lord, stop.", re, ["lord", "god"])).toBe(true);
    expect(isStopCommand("Lord, stop.", re)).toBe(false);
  });
  it("not requests that happen to contain a stop word", () => {
    for (const t of ["Stop the build pipeline.", "Cancel my 3 pm meeting.", "Is that enough money for rent?", "Pause the music", "", "(music)", "Check my emails."])
      expect(isStopCommand(t, re), t).toBe(false);
  });
});

describe('wake only on "Hey Claude"', async () => {
  const { wakeMatcher, stripWakeWord, isLoneWakeWord, namePrefix } = await import("../src/main/voice/stt.js");
  const greet = ["hey", "hi", "hello"];
  const re = wakeMatcher("Claude", ["claud", "clawed", "klaud", "clode", "cloud", "bot"], greet);
  const lone = ["lord", "god", "clod", "cloud", "clause", "fjord"];
  const wakes = (t: string) => stripWakeWord(t, re) !== null || isLoneWakeWord(t, lone, greet) !== null;
  it("wakes with a greeting", () => {
    for (const t of ["Hey Claude.", "Hey, Claude!", "Hey Claude, check my emails.", "Hi Claude, what's the date?", "Hey bot.", "Hey, Bot, add 500 for lunch.", "Hey God!", "Hey, Lord.", "Hello Claude"])
      expect(wakes(t), t).toBe(true);
    expect(stripWakeWord("Hey Claude, check my emails.", re)).toBe("check my emails.");
  });
  it("never on the bare name or other words", () => {
    for (const t of ["Claude.", "Claude, check my emails.", "God!", "Lord.", "Bot.", "Hot bot.", "Pot.", "Hey pot.", "Oh God", "Okay Claude.", "give the tickets to Claude", "the bot is down", "Hey, God's sake, stop it"])
      expect(wakes(t), t).toBe(false);
  });
  it("commands lose only a leading name", () => {
    const name = namePrefix(["Claude", "claud", "bot", ...lone]);
    expect(stripWakeWord("Claude, check my emails.", name)).toBe("check my emails.");
    expect(stripWakeWord("Remind me to call the bank. God, I keep forgetting.", name)).toBeNull();
  });
});
