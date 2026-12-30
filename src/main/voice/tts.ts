import { spawn, type ChildProcess } from "node:child_process";

/** Text-to-speech using the built-in macOS `say` command. */
export class Speaker {
  private proc: ChildProcess | null = null;
  private active = false;
  private turn = 0; // changes on every speak/stop, so a reply that was cut off doesn't carry on
  constructor(private voice: string) {}

  get speaking(): boolean {
    return this.active;
  }

  /** Read the whole text aloud, a few sentences at a time. `onChunk` gets what can be heard right now. */
  async speak(text: string, onChunk?: (nowSaying: string) => void): Promise<void> {
    this.stop();
    const chunks = speechChunks(toSpeech(text));
    if (!chunks.length) return;
    const turn = this.turn;
    this.active = true;
    for (let i = 0; i < chunks.length && this.turn === turn; i++) {
      // The previous part counts too: the microphone audio being checked lags a little behind.
      onChunk?.(chunks.slice(Math.max(0, i - 1), i + 1).join(" "));
      await this.say(chunks[i]);
    }
    if (this.turn === turn) this.active = false;
  }

  stop(): void {
    this.turn++;
    this.active = false;
    this.proc?.kill("SIGTERM");
    this.proc = null;
  }

  private say(text: string): Promise<void> {
    return new Promise((resolve) => {
      const p = spawn("/usr/bin/say", [...(this.voice ? ["-v", this.voice] : []), "--", text]);
      this.proc = p;
      const done = () => {
        if (this.proc === p) this.proc = null;
        resolve();
      };
      p.on("exit", done);
      p.on("error", done);
    });
  }
}

/** Markdown as plain text to read aloud, in full. Code blocks are left out; the panel shows them. */
export function toSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, "\n")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/[^\s)>\]]+/g, "link")
    .split("\n")
    .map(speechLine)
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** One line, ending in punctuation so headings and list items are followed by a pause. */
function speechLine(line: string): string {
  let s = line.trim();
  if (/^[|\s:-]*$/.test(s) || /^([*_]\s*){3,}$/.test(s)) return ""; // blank, table divider or horizontal rule
  if (/^\|.*\|$/.test(s)) s = s.slice(1, -1).split("|").map((c) => c.trim()).filter(Boolean).join(", ");
  s = s
    .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, "")
    .replace(/[*_~>#]/g, "")
    .replace(/₹\s?/g, "rupees ")
    .trim();
  return !s || /[.!?:;,…]["'”’)\]]*$/.test(s) ? s : `${s}.`;
}

const CHUNK_CHARS = 300;

/** Whole sentences grouped into parts of about CHUNK_CHARS. "6.85" and "1. Ask Priya" are never split. */
export function speechChunks(text: string): string[] {
  const chunks: string[] = [];
  for (const s of text.split(/(?<=[^\s\d][.!?…]["'”’)\]]*)\s+/).filter(Boolean)) {
    const last = chunks.length - 1;
    if (last >= 0 && chunks[last].length + s.length < CHUNK_CHARS) chunks[last] += ` ${s}`;
    else chunks.push(s);
  }
  return chunks;
}
