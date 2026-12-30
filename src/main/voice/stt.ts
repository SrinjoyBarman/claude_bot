import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeWav } from "./wav.js";
import { expandHome, newId, run, which } from "../util.js";

/** Speech-to-text with a local whisper.cpp binary (Metal-accelerated on Apple Silicon). */
export class WhisperStt {
  constructor(private binary: string, private modelPath: string) {}

  async ready(): Promise<{ ok: boolean; detail: string }> {
    const bin = this.binary.includes("/") ? this.binary : await which(this.binary);
    if (!bin) return { ok: false, detail: `${this.binary} not found — run npm run setup` };
    if (!fs.existsSync(expandHome(this.modelPath))) return { ok: false, detail: `model missing: ${this.modelPath}` };
    return { ok: true, detail: "whisper.cpp ready" };
  }

  async transcribe(samples: Int16Array, opts: { model?: string; prompt?: string } = {}): Promise<string> {
    const file = path.join(os.tmpdir(), `claude-bot-${newId()}.wav`);
    fs.writeFileSync(file, encodeWav(samples));
    try {
      const args = ["-m", expandHome(opts.model ?? this.modelPath), "-f", file, "-l", "en", "-nt", "-np", "-t", String(Math.min(8, os.cpus().length))];
      if (opts.prompt) args.push("--prompt", opts.prompt);
      const r = await run(this.binary, args, { timeoutMs: 60_000 });
      if (r.code !== 0) throw new Error(`whisper failed: ${r.stderr.slice(0, 400)}`);
      return cleanTranscript(r.stdout);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }
}

export function cleanTranscript(raw: string): string {
  return raw
    .replace(/\[[A-Z_ ]+\]|\[(?:music|noise|silence|sound|blank_audio)[^\]]*\]/gi, "") // [SOUND], [BLANK_AUDIO], [Music]
    .replace(/\((?:music|silence|noise|inaudible)[^)]*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Build a matcher for the wake word (and the spellings whisper may produce for it) at the start of an utterance.
 * With `greetings` ("hey", "hi"), one of them must come first: "Hey Claude" wakes, a bare "Claude" doesn't.
 */
export function wakeMatcher(word: string, aliases: string[] = [], greetings?: string[]): RegExp {
  const words = [word, ...aliases].map((w) => w.trim()).filter(Boolean).map(escape);
  const greet = greetings?.length ? `(?:${greetings.map(escape).join("|")})[\\s,]+` : `(?:(?:hey|hi|ok|okay)[\\s,]+)?`;
  // At the start, or after the end of a sentence or a comma (so "the slate roof" mid-sentence doesn't count).
  return new RegExp(`(?:^|[.!?,;]\\s*|\\s-\\s)\\s*${greet}(?:${words.join("|")})\\b[\\s,.!?:-]*`, "i");
}

const LEAD = ["hey", "hi", "ok", "okay"];
const words = (t: string) =>
  t
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ") // whisper's sound tags: "(dog barks)"
    .toLowerCase()
    .replace(/[^a-z'\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

/** Matches a leading "Hey Claude," / "Claude," / "Lord," at the very start of what was said (for commands). */
export function namePrefix(names: string[]): RegExp {
  const w = names.map((x) => x.trim()).filter(Boolean).map(escape);
  return new RegExp(`^\\s*(?:(?:hey|hi|hello|ok|okay)[\\s,]+)?(?:${w.join("|")})\\b[\\s,.!?:-]*`, "i");
}

/**
 * True when a short utterance is only one of the words whisper writes for the wake word said on its own
 * ("Lord." or "Hey God!" for "Claude"), optionally after hey/hi/ok. Anything more ("Oh God") doesn't count.
 * Returns the word heard, or null.
 */
export function isLoneWakeWord(text: string, loneAliases: string[], greetings?: string[]): string | null {
  const w = words(text);
  if (greetings?.length) {
    // "Hey God!" yes; "God!" alone no.
    if (w.length !== 2 || !greetings.map((g) => g.toLowerCase()).includes(w[0])) return null;
    w.shift();
  }
  while (w.length > 1 && LEAD.includes(w[0])) w.shift();
  if (w.length !== 1) return null;
  return loneAliases.some((a) => a.toLowerCase() === w[0]) ? w[0] : null;
}

/**
 * If the utterance contains the wake word, returns what was said after it (possibly ""), else null.
 * The word may come anywhere: in a noisy room other people's speech can run straight into "Slate, …".
 */
export function stripWakeWord(text: string, matcher: RegExp): string | null {
  const m = text.match(matcher);
  if (!m || m.index === undefined) return null;
  return text.slice(m.index + m[0].length).trim();
}

const STOP_WORDS = ["stop", "quiet", "enough", "shut up", "be quiet", "hush", "cancel", "pause"];

/**
 * True if, while the assistant was speaking, the user said a stop command ("stop", "stop it", "that's enough").
 * The mic also hears the assistant's own voice, so its words are taken out first; what is left must be a stop
 * command on its own. So "stop the build" from the user, or "stop" in its own answer, doesn't count.
 */
export function heardStop(transcript: string, speaking: string, wakeRe: RegExp, wakeSoundsLike: string[] = []): boolean {
  const own = words(speaking);
  const left = words(transcript).filter((w) => {
    const i = own.indexOf(w);
    if (i < 0) return true;
    own.splice(i, 1);
    return false;
  });
  return isStopCommand(left.join(" "), wakeRe, wakeSoundsLike);
}

/**
 * True when the whole utterance is a stop command ("Stop.", "Claude, stop", "okay, that's enough"):
 * a short phrase with a stop word, once the wake word and hey/ok are taken off.
 */
export function isStopCommand(text: string, wakeRe: RegExp, wakeSoundsLike: string[] = []): boolean {
  const rest = stripWakeWord(text, wakeRe) ?? text;
  const w = words(rest.replace(/\bshut up\b/gi, "shutup").replace(/\bbe quiet\b/gi, "quiet")).filter((x) => !LEAD.includes(x));
  if (!w.length || w.length > 4) return false;
  // Exactly one stop word and nothing but filler: "stop it", "that's enough", but not "stop the build".
  const stops = w.filter((x) => STOP_COMMAND_WORDS.includes(x));
  // A misheard wake word ("Lord, stop.") is fine too.
  return stops.length >= 1 && w.every((x) => STOP_COMMAND_WORDS.includes(x) || STOP_FILLER.includes(x) || wakeSoundsLike.includes(x));
}

const STOP_COMMAND_WORDS = ["stop", "quiet", "enough", "shutup", "hush", "cancel"];
const STOP_FILLER = ["it", "now", "please", "that", "that's", "thats", "talking", "listening", "right", "just", "all", "claude"];
