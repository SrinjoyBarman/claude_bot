import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR } from "../config.js";
import { EnergyVad } from "./vad.js";
import { WhisperStt, heardStop, isLoneWakeWord, isStopCommand, namePrefix, stripWakeWord, wakeMatcher } from "./stt.js";
import { concat, rms } from "./wav.js";
import { SILENCE_LEVEL, type Voiceprint } from "./voiceprint.js";
import { expandHome } from "../util.js";
import type { Settings } from "../config.js";

interface PorcupineLike {
  frameLength: number;
  process(frame: Int16Array): number;
  release(): void;
}

type Phase = "wake" | "command" | "transcribing" | "paused" | "teaching";

/**
 * Turns the 16 kHz microphone stream from the overlay into commands.
 *
 * Events: "stop" (stop word while speaking), "wake", "listening" (bool), "transcribing", "command" (text, tag, trusted), "no-speech" (tag, someoneElse), "level" (0..1), "error" (Error)
 */
export class VoiceController extends EventEmitter {
  private phase: Phase = "wake";
  private porcupine: PorcupineLike | null = null;
  private pcBuf: Int16Array = new Int16Array(0);
  private vad: EnergyVad;
  private wakeVad = new EnergyVad(500);
  private cmdChunks: Int16Array[] = [];
  private cmdStartedAt = 0;
  private noSpeechMs = 8000;
  private maxMs = 60_000;
  /** What this recording is an answer to (an approval request), passed on with the command. */
  private tag: string | null = null;
  /** The approval request waiting right now, if any. Set by the app. */
  currentTag: () => string | null = () => null;
  /** While listening: spots a short phrase that is only "stop" / "stop it", to end at once instead of after the pause. */
  private stopVad = new EnergyVad(STOP_PAUSE_MS);
  private stopSegStart = -1;
  private stopChecking = false;
  /** Live audio dropped at the start of a listen (the tail of its own voice right after speaking). */
  private ignoreMs = 0;
  /** True while the assistant is working on or speaking an answer: a heard "stop" then stops it. Set by the app. */
  busy = false;
  private get greetings(): string[] | undefined {
    return this.settings.wake.requireGreeting ? (this.settings.wake.greetings ?? ["hey"]) : undefined;
  }
  private get loneWords(): string[] {
    return (this.settings.wake.loneAliases ?? []).map((w) => w.toLowerCase());
  }
  private heardSpeech = false;
  private preroll: Int16Array[] = [];
  private segChunks: Int16Array[] = [];
  private segActive = false;
  private wakeBusy = false;
  /** Audio heard since the last segment went to whisper, so speech after the wake word isn't lost while it is checked. */
  private tail: Int16Array[] = [];
  private stt: WhisperStt;
  /** Wakes it: "Hey Claude" (a greeting is required when wake.requireGreeting is set). */
  private wakeRe: RegExp;
  /** Strips a leading "(Hey) Claude," or a misheard "Lord," from what was said, for commands and stops. */
  private nameRe: RegExp;
  wakeMode: "porcupine" | "whisper" | "hotkey-only" = "hotkey-only";
  /**
   * While true (TTS playing), the wake word is ignored so it doesn't hear itself; only a stop word ("stop",
   * "quiet", "enough") counts, and emits "stop". `speakingText` is what it is saying, so its own words are ignored.
   */
  suppressWake = false;
  speakingText = "";
  /** The user's voice, once taught: everything else (songs, videos, other people) is then ignored. */
  voiceprint: Voiceprint | null = null;
  /** Parts of cmdChunks with the user's voice, as [first, last + 1] frame numbers. */
  private mine: [number, number][] = [];
  private lastMineAt = 0;
  private framesToCheck = 0;
  private heardOthers = false;
  /** ⏸ is on. Kept while a shortcut request is being recorded, so listening pauses again afterwards. */
  private muted = false;
  private teaching: { frames: Int16Array[]; left: number; done: (r: Int16Array | null) => void } | null = null;
  private stats = { frames: 0, peak: 0, sum: 0, since: Date.now() };

  constructor(private settings: Settings, private getSecret: (k: string) => string | undefined) {
    super();
    this.vad = new EnergyVad(settings.vad.silenceMs);
    this.stt = new WhisperStt(settings.whisper.binary, settings.whisper.model);
    this.wakeRe = wakeMatcher(settings.wake.word, settings.wake.aliases, this.greetings);
    this.nameRe = namePrefix([settings.wake.word, ...settings.wake.aliases, ...(settings.wake.loneAliases ?? [])]);
  }

  async init(): Promise<{ wakeMode: VoiceController["wakeMode"]; sttReady: boolean; detail: string }> {
    const stt = await this.stt.ready();
    const want = this.settings.wake.mode;
    const accessKey = this.getSecret("PICOVOICE_ACCESS_KEY");
    const ppn = expandHome(this.settings.wake.porcupineKeywordPath);
    if ((want === "auto" || want === "porcupine") && accessKey && fs.existsSync(ppn)) {
      try {
        const mod = (await import("@picovoice/porcupine-node")) as unknown as {
          Porcupine?: new (k: string, kw: string[], s: number[]) => PorcupineLike;
          default?: { Porcupine: new (k: string, kw: string[], s: number[]) => PorcupineLike };
        };
        const Ctor = mod.Porcupine ?? mod.default!.Porcupine;
        this.porcupine = new Ctor(accessKey, [ppn], [this.settings.wake.sensitivity]);
        this.wakeMode = "porcupine";
      } catch (e) {
        this.emit("error", new Error(`Porcupine failed to start: ${(e as Error).message}`));
      }
    }
    if (!this.porcupine && (want === "auto" || want === "whisper") && stt.ok && fs.existsSync(expandHome(this.settings.whisper.wakeModel))) {
      this.wakeMode = "whisper";
    }
    voiceLog(`init: wake=${this.wakeMode}, stt=${stt.ok ? "ok" : stt.detail}`);
    setTimeout(() => this.stats.frames === 0 && voiceLog("mic: NO audio frames received 10s after start"), 10_000);
    return { wakeMode: this.wakeMode, sttReady: stt.ok, detail: stt.detail };
  }

  setPaused(paused: boolean): void {
    this.muted = paused;
    if (this.phase === "teaching" || this.phase === "transcribing") return; // they go back to paused when done
    if (paused) this.phase = "paused";
    else if (this.phase === "paused") this.phase = "wake";
  }

  /** What to do when not recording: wait for the wake word, or nothing while paused. */
  private get resting(): Phase {
    return this.muted ? "paused" : "wake";
  }

  /** Record the user reading aloud, to learn their voice. Null if cancelled. Kept in memory only. */
  recordForTeaching(ms: number): Promise<Int16Array | null> {
    if (this.capturing || this.teaching) return Promise.resolve(null);
    this.phase = "teaching";
    return new Promise((done) => (this.teaching = { frames: [], left: (ms / 1000) * 16_000, done }));
  }

  cancelTeaching(): void {
    this.endTeaching(null);
  }

  get isTeaching(): boolean {
    return this.teaching !== null;
  }

  private endTeaching(result: Int16Array | null): void {
    const t = this.teaching;
    if (!t) return;
    this.teaching = null;
    this.phase = this.resting;
    t.done(result);
  }

  get paused(): boolean {
    return this.muted;
  }

  get recording(): boolean {
    return this.phase === "command";
  }

  /** True while a command is being recorded or transcribed. */
  get capturing(): boolean {
    return this.phase === "command" || this.phase === "transcribing";
  }

  /** Start capturing a command right away (hotkey, follow-up question, confirmation). */
  listenNow(opts: { noSpeechMs?: number; ignoreMs?: number; silenceMs?: number; maxMs?: number } = {}): void {
    if (this.phase === "transcribing" || this.phase === "teaching") return;
    this.noSpeechMs = opts.noSpeechMs ?? this.settings.vad.noSpeechTimeoutMs;
    this.ignoreMs = opts.ignoreMs ?? 0;
    this.maxMs = opts.maxMs ?? this.settings.vad.maxRecordMs;
    this.tag = this.currentTag();
    this.vad.silenceMs = opts.silenceMs ?? this.settings.vad.silenceMs;
    this.phase = "command";
    this.cmdChunks = [];
    this.speakerLevels = [];
    this.heardSpeech = false;
    this.cmdStartedAt = Date.now();
    this.mine = [];
    this.framesToCheck = 0;
    this.heardOthers = false;
    this.vad.reset();
    this.vad.copyBackground(this.wakeVad); // the wake listener hears the room all the time
    this.stopVad.reset();
    this.stopVad.copyBackground(this.wakeVad);
    this.stopSegStart = -1;
    this.emit("listening", true);
  }

  cancelListening(): void {
    if (this.phase === "command") {
      this.phase = this.resting;
      this.emit("listening", false);
    }
  }

  /** Feed one chunk of 16 kHz mono PCM from the renderer. */
  pushFrame(frame: Int16Array): void {
    const level = rms(frame);
    this.emit("level", Math.min(1, level * 8));
    const st = this.stats;
    st.frames++;
    st.sum += level;
    st.peak = Math.max(st.peak, level);
    if (Date.now() - st.since >= 30_000) {
      voiceLog(`mic: ${st.frames} frames in ${Math.round((Date.now() - st.since) / 1000)}s, avg level ${(st.sum / st.frames).toFixed(4)}, peak ${st.peak.toFixed(4)}, phase ${this.phase}`);
      this.stats = { frames: 0, peak: 0, sum: 0, since: Date.now() };
    }
    switch (this.phase) {
      case "paused":
      case "transcribing":
        return;
      case "teaching": {
        const t = this.teaching!;
        t.frames.push(frame);
        t.left -= frame.length;
        if (t.left <= 0) this.endTeaching(concat(t.frames));
        return;
      }
      case "command":
        return this.onCommandFrame(frame);
      case "wake":
        return this.onWakeFrame(frame);
    }
  }

  private onWakeFrame(frame: Int16Array): void {
    if (this.porcupine) {
      this.preroll.push(frame);
      if (this.preroll.length > CHECK_FRAMES) this.preroll.shift();
      const merged = new Int16Array(this.pcBuf.length + frame.length);
      merged.set(this.pcBuf);
      merged.set(frame, this.pcBuf.length);
      const n = this.porcupine.frameLength;
      let off = 0;
      while (merged.length - off >= n) {
        if (this.porcupine.process(merged.subarray(off, off + n)) >= 0) {
          this.pcBuf = new Int16Array(0);
          if (this.voiceprint && !this.voiceprint.contains(concat(this.preroll), "short")) {
            voiceLog("wake word in another voice: ignored");
            return;
          }
          this.emit("wake");
          this.listenNow();
          return;
        }
        off += n;
      }
      this.pcBuf = merged.slice(off);
      return;
    }
    if (this.wakeMode !== "whisper") return;

    // Whisper keyword spotting: transcribe short speech segments and look for the wake word at the start.
    this.preroll.push(frame);
    if (this.preroll.length > 12) this.preroll.shift();
    this.tail.push(frame);
    if (this.tail.length > 320) this.tail.shift(); // ~10 s
    const ev = this.wakeVad.push(frame);
    if (process.env.CLAUDE_BOT_VAD_DEBUG) {
      this.dbg.push(rms(frame));
      if (this.dbg.length >= 16) {
        const sorted = this.dbg.slice().sort((x, y) => x - y);
        voiceLog(`dbg wake p10=${sorted[1].toFixed(3)} p50=${sorted[8].toFixed(3)} p90=${sorted[14].toFixed(3)} thr=${this.wakeVad.threshold.toFixed(3)} seg=${this.segActive}`);
        this.dbg = [];
      }
    }
    if (ev === "speech_start" && !this.segActive) {
      this.segActive = true;
      this.segChunks = [...this.preroll];
    } else if (this.segActive) {
      this.segChunks.push(frame);
    }
    const segMs = (this.segChunks.reduce((n, c) => n + c.length, 0) / 16000) * 1000;
    const capped = segMs > (this.suppressWake ? STOP_WINDOW_MS : WAKE_WINDOW_MS);
    if (this.segActive && (ev === "speech_end" || capped)) {
      const seg = this.segChunks;
      const audio = concat(seg);
      // Long stretch of speech (e.g. people talking nearby): check it in overlapping windows so a "Slate"
      // isn't buried in, or cut across, someone else's sentence.
      this.segActive = capped;
      this.segChunks = capped ? seg.slice(-WAKE_OVERLAP_FRAMES) : [];
      if (this.wakeBusy || segMs < 350) {
        voiceLog(`speech segment ${Math.round(segMs)}ms skipped (${this.wakeBusy ? "still transcribing the last one" : "too short"})`);
        return;
      }
      this.wakeBusy = true;
      this.tail = [];
      if (this.suppressWake) {
        // Speaking: only listen for "stop".
        const speaking = this.speakingText;
        this.stt
          .transcribe(audio, { model: this.settings.whisper.wakeModel })
          .then((text) => {
            const stop = heardStop(text, speaking, this.nameRe, this.loneWords);
            voiceLog(`while speaking (${Math.round(segMs)}ms): ${stop ? `"${text}" → STOP` : `${hidden(text)} → ignored`}`);
            if (stop && this.suppressWake) this.emit("stop");
          })
          .catch((e) => this.emit("error", e))
          .finally(() => (this.wakeBusy = false));
        return;
      }
      this.checkWake(audio, segMs)
        .then((rest) => {
          if (rest === null || this.phase !== "wake") return;
          this.emit("wake");
          // Never treat the end of this short segment as the end of the command: it ends at a half-second pause.
          // Start the command with everything said so far (this segment plus anything spoken while it was being
          // checked) and keep listening until the user really stops (vad.silenceMs). The whole recording is then
          // transcribed with the main model and the wake word stripped from it.
          const heard = [...seg, ...this.tail];
          this.tail = [];
          this.segActive = false;
          this.segChunks = [];
          this.listenNow();
          for (const f of heard) {
            if ((this.phase as Phase) !== "command") break;
            this.onCommandFrame(f, true);
          }
        })
        .catch((e) => this.emit("error", e))
        .finally(() => (this.wakeBusy = false));
    }
  }

  /**
   * Transcribe a speech segment and look for the wake word (or, while busy, a stop command). Short segments,
   * where a lone "Claude" lives, are checked with the more accurate main model first, then the wake model.
   * Returns what followed the wake word ("" if nothing), or null if there was none.
   */
  private async checkWake(audio: Int16Array, segMs: number): Promise<string | null> {
    const { model, wakeModel } = this.settings.whisper;
    const models = segMs <= SHORT_SEGMENT_MS && model !== wakeModel ? [model, wakeModel] : [wakeModel];
    const lone = this.settings.wake.loneAliases ?? [];
    for (const m of models) {
      // No prompt here: a prompt like "Slate," makes whisper treat the word as already said and leave it out.
      const text = await this.stt.transcribe(audio, { model: m });
      const tag = `wake check (${Math.round(segMs)}ms, ${path.basename(m).replace(/^ggml-|\.bin$/g, "")})`;
      if (this.busy && isStopCommand(text, this.nameRe, this.loneWords)) {
        voiceLog(`${tag}: "${text}" → STOP`);
        this.emit("stop");
        return null;
      }
      const rest = stripWakeWord(text, this.wakeRe);
      const heardAs = rest === null && segMs < LONE_WAKE_MAX_MS ? isLoneWakeWord(text, lone, this.greetings) : null;
      voiceLog(`${tag}: ${rest !== null ? `"${text}" → WAKE` : heardAs ? `"${text}" → WAKE (heard as "${heardAs}")` : `${hidden(text)} → no wake word`}`);
      if ((rest !== null || heardAs) && this.voiceprint && !this.voiceprint.contains(audio, "short")) {
        voiceLog(`${tag}: another voice, ignored`);
        return null;
      }
      if (rest !== null) return rest;
      if (heardAs) return "";
    }
    return null;
  }

  private dbg: number[] = [];
  private speakerLevels: number[] = [];

  /** Send what has been recorded so far as the command (⌥Space or "Send" while listening). */
  finishNow(): void {
    if (this.phase !== "command") return;
    voiceLog(`command ended after ${((Date.now() - this.cmdStartedAt) / 1000).toFixed(1)}s (sent by the user)`);
    void this.finishCommand(true);
  }

  private onCommandFrame(frame: Int16Array, replay = false): void {
    if (!replay && this.ignoreMs && Date.now() - this.cmdStartedAt < this.ignoreMs) return;
    this.cmdChunks.push(frame);
    // Learn how loud the user is from their first ~2 s of speech. Anything well below that (other people
    // talking further away) then counts as a pause, so the command can end in a noisy room.
    const lvl = rms(frame);
    if (lvl > this.vad.threshold && this.speakerLevels.length < 60) {
      this.speakerLevels.push(lvl);
      // Only in a noisy room: in a quiet one, silence is enough, and a voice that trails off must not count as a pause.
      if (this.speakerLevels.length >= 20 && this.vad.level > NOISY_ROOM_LEVEL) {
        const sorted = this.speakerLevels.slice().sort((a, b) => a - b);
        this.vad.speakerFloor = sorted[Math.floor(sorted.length * 0.75)] * SPEAKER_PAUSE_RATIO;
      }
    }
    if (process.env.CLAUDE_BOT_VAD_DEBUG) {
      this.dbg.push(rms(frame));
      if (this.dbg.length >= 16) {
        const sorted = this.dbg.slice().sort((x, y) => x - y);
        voiceLog(`dbg ${replay ? "replay" : "live"} p10=${sorted[1].toFixed(3)} p50=${sorted[8].toFixed(3)} p90=${sorted[14].toFixed(3)} thr=${this.vad.threshold.toFixed(3)}`);
        this.dbg = [];
      }
    }
    const ev = this.vad.push(frame);
    if (this.voiceprint) this.checkVoice(this.voiceprint, frame);
    else if (ev === "speech_start") this.heardSpeech = true;
    if (replay) return; // buffered audio: only note whether speech started; live frames decide when it ends
    this.spotStop(frame);
    if ((this.phase as Phase) !== "command") return;
    const elapsed = Date.now() - this.cmdStartedAt;
    if (!this.heardSpeech && elapsed > this.noSpeechMs) {
      this.phase = this.resting;
      this.emit("listening", false);
      if (this.heardOthers) voiceLog("command: only other voices or music heard, ignored");
      this.emit("no-speech", this.tag, this.heardOthers);
      return;
    }
    // With a saved voice, only that voice counts: a song that plays on doesn't keep the recording going.
    const paused = this.voiceprint ? Date.now() - this.lastMineAt > this.vad.silenceMs : ev === "speech_end";
    if ((this.heardSpeech && paused) || elapsed > this.maxMs) {
      voiceLog(`command ended after ${(elapsed / 1000).toFixed(1)}s (${paused ? "pause" : "time limit"}; background ${this.vad.level.toFixed(3)}, your level ≈ ${(this.vad.speakerFloor / SPEAKER_PAUSE_RATIO).toFixed(3)}, threshold ${this.vad.threshold.toFixed(3)})`);
      void this.finishCommand();
    }
  }

  /** Twice a second, check whether the last 1.5 s has the user's voice in it. */
  private checkVoice(voice: Voiceprint, frame: Int16Array): void {
    if (rms(frame) > SILENCE_LEVEL) this.lastSoundAt = Date.now();
    if (++this.framesToCheck < CHECK_EVERY_FRAMES) return;
    this.framesToCheck = 0;
    const end = this.cmdChunks.length;
    const from = Math.max(0, end - CHECK_FRAMES);
    const recent = this.cmdChunks.slice(from);
    if (recent.filter((f) => rms(f) > SILENCE_LEVEL).length < MIN_SOUND_FRAMES) return;
    if (!voice.isUser(concat(recent), this.heardSpeech ? "keep" : "start")) {
      this.heardOthers = true;
      return;
    }
    this.heardSpeech = true;
    this.lastMineAt = Math.max(this.lastMineAt, this.lastSoundAt); // the silence after a phrase is already part of the pause
    const last = this.mine.at(-1);
    if (last && from - last[1] <= JOIN_FRAMES) last[1] = end;
    else this.mine.push([from, end]);
  }
  private lastSoundAt = 0;

  /** The recording without the parts that have no sign of the user's voice. */
  private onlyMine(): Int16Array[] {
    let done = 0;
    return this.mine.flatMap(([from, to]) => {
      const part = this.cmdChunks.slice(Math.max(done, from - PAD_FRAMES), to + PAD_FRAMES);
      done = to + PAD_FRAMES;
      return part;
    });
  }

  /**
   * Each short phrase followed by a pause (STOP_PAUSE_MS) is transcribed on its own; if the whole phrase is a
   * stop command, listening ends right there. Longer phrases, or ones with anything else in them, are left for
   * the full command ("stop the build pipeline" is a request, not a stop).
   */
  private spotStop(frame: Int16Array): void {
    const ev = this.stopVad.push(frame);
    if (ev === "speech_start") {
      this.stopSegStart = Math.max(0, this.cmdChunks.length - 1 - STOP_PREROLL_FRAMES);
      return;
    }
    if (ev !== "speech_end" || this.stopSegStart < 0) return;
    const seg = this.cmdChunks.slice(this.stopSegStart);
    this.stopSegStart = -1;
    const ms = (seg.reduce((n, c) => n + c.length, 0) / 16000) * 1000;
    if (ms > STOP_PHRASE_MAX_MS || this.stopChecking) return;
    this.stopChecking = true;
    const startedAt = this.cmdStartedAt;
    this.stt
      .transcribe(concat(seg), { model: this.settings.whisper.wakeModel })
      .then((text) => {
        const stop = isStopCommand(text, this.nameRe, this.loneWords);
        voiceLog(`listening, phrase (${Math.round(ms)}ms): ${stop ? `"${text}" → STOP` : `${hidden(text)} → carry on`}`);
        if (!stop || this.phase !== "command" || this.cmdStartedAt !== startedAt) return;
        this.phase = this.resting;
        this.emit("listening", false);
        this.emit("stop");
      })
      .catch(() => {})
      .finally(() => (this.stopChecking = false));
  }

  /** `sentByUser`: the shortcut was pressed again, so everything is sent, whoever is speaking. */
  private async finishCommand(sentByUser = false): Promise<void> {
    // An answer in someone else's voice (or in a song) must never approve anything.
    const trusted = !this.voiceprint || this.mine.length > 0;
    const audio = concat(this.voiceprint && !sentByUser ? this.onlyMine() : this.cmdChunks);
    this.phase = "transcribing";
    const tag = this.tag;
    this.emit("listening", false);
    this.emit("transcribing");
    try {
      const text = await this.stt.transcribe(audio, { prompt: `${this.settings.wake.word}, Claude, Jira, Azure DevOps, Copilot, Outlook, Gmail, Google Calendar, Google Meet, VS Code, rupees.` });
      if (isStopCommand(text, this.nameRe, this.loneWords)) {
        voiceLog(`command: "${text}" → STOP`);
        this.emit("stop");
        return;
      }
      // Drop anything before "Hey Claude" (others talking nearby), else a leading "Claude," / "Lord,".
      const command = stripWakeWord(text, this.wakeRe) ?? stripWakeWord(text, this.nameRe) ?? text;
      voiceLog(`command: "${text}"`);
      if (!command) voiceLog("command was empty");
      this.phase = this.resting; // before the event, so its handler can start listening again
      if (command) this.emit("command", command, tag, trusted);
      else this.emit("no-speech", tag, false);
    } catch (e) {
      this.emit("error", e as Error);
    } finally {
      if (this.phase === "transcribing") this.phase = this.resting;
    }
  }

  dispose(): void {
    this.porcupine?.release();
  }
}

/** For the log: speech that wasn't meant for the assistant is counted, never written down. */
const hidden = (text: string) => (process.env.CLAUDE_BOT_VAD_DEBUG ? `"${text}"` : `${text.split(/\s+/).filter(Boolean).length} words`);

/** Voice checks: 1.5 s of audio, every 0.5 s (frames are 32 ms). */
const CHECK_FRAMES = 47;
const CHECK_EVERY_FRAMES = 16;
const MIN_SOUND_FRAMES = 9;
/** Kept around the user's speech, and the longest gap between two stretches of it that is kept too. */
const PAD_FRAMES = 12;
const JOIN_FRAMES = 32;

const WAKE_WINDOW_MS = 4000;
/** Shorter windows while speaking, so "stop" is caught quickly over the assistant's own voice. */
const STOP_WINDOW_MS = 1500;
/** A segment this short that is a near miss of the wake word ("Toby?") counts: it was said on its own. */
const LONE_WAKE_MAX_MS = 1800;
/** While listening, a phrase this short followed by this long a pause is checked for "stop" straight away. */
const STOP_PHRASE_MAX_MS = 2000;
const STOP_PAUSE_MS = 500;
const STOP_PREROLL_FRAMES = 6;
/** Segments up to this long are wake-checked with the main (small) model first: ~0.5 s each on Apple Silicon. */
const SHORT_SEGMENT_MS = 2500;
const WAKE_OVERLAP_FRAMES = 31; // ~1 s carried into the next window
/** A frame quieter than this fraction of the user's typical speaking level counts as a pause. */
const SPEAKER_PAUSE_RATIO = 0.25; // ~12 dB below the user's usual level
/** Background level (RMS) above which the room counts as noisy (people talking nearby). */
const NOISY_ROOM_LEVEL = 0.015;

const LOG = path.join(CONFIG_DIR, "logs", "voice.log");
/** Append to ~/.claude_bot/logs/voice.log (what the mic delivered, and what was said to the assistant). Kept under 1 MB. */
export function voiceLog(line: string): void {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1_000_000) fs.renameSync(LOG, `${LOG}.1`);
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never break voice */
  }
}
