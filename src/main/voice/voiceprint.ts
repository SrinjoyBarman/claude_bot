/**
 * Tells the user's voice from songs, videos and other people. The model turns a stretch of audio into a list of
 * numbers that is similar for the same speaker. No Electron import, so it can be unit tested with a fake model.
 */
import { rms } from "./wav.js";

export type Embed = (samples: Float32Array) => Float32Array;
export type Strictness = "relaxed" | "normal" | "strict";
/** How sure to be: "start" of a request, "keep" listening, or a "short" phrase, which always scores lower. */
export type MatchKind = "start" | "keep" | "short";
export interface SavedVoice { mean: number[]; threshold: number }

const RATE = 16_000;
export const WINDOW_SAMPLES = 1.5 * RATE;
const HOP_SAMPLES = 0.5 * RATE;
const FRAME = 512;
/** Quieter than this (RMS) is treated as silence. */
export const SILENCE_LEVEL = 0.012;
const MIN_WINDOW_SPEECH = 0.5; // share of a teaching window that must be speech
const MIN_WINDOWS = 16; // about 8 s of speech
const SAME_VOICE = 0.4;
const MIN_PHRASE = 0.3 * RATE;
const EASIER: Record<MatchKind, number> = { start: 0, keep: 0.08, short: 0.12 };
const STRICTER: Record<Strictness, number> = { relaxed: -0.07, normal: 0, strict: 0.07 };

const toFloat = (s: Int16Array) => Float32Array.from(s, (x) => x / 32768);

function normalise(v: ArrayLike<number>): number[] {
  const a = Array.from(v);
  const len = Math.hypot(...a) || 1;
  return a.map((x) => x / len);
}
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

/** Cut the silence off both ends. Empty if there is nothing but silence. */
export function trimSilence(s: Int16Array): Int16Array {
  let from = -1;
  let to = 0;
  for (let i = 0; i < s.length; i += FRAME) {
    if (rms(s.subarray(i, i + FRAME)) <= SILENCE_LEVEL) continue;
    if (from < 0) from = i;
    to = Math.min(s.length, i + FRAME);
  }
  return from < 0 ? s.subarray(0, 0) : s.subarray(from, to);
}

function windows(s: Int16Array): Int16Array[] {
  if (s.length <= WINDOW_SAMPLES) return [s];
  const out: Int16Array[] = [];
  for (let i = 0; i + WINDOW_SAMPLES <= s.length; i += HOP_SAMPLES) out.push(s.subarray(i, i + WINDOW_SAMPLES));
  if ((s.length - WINDOW_SAMPLES) % HOP_SAMPLES) out.push(s.subarray(-WINDOW_SAMPLES));
  return out;
}

function speechShare(s: Int16Array): number {
  let voiced = 0;
  let n = 0;
  for (let i = 0; i < s.length; i += FRAME, n++) if (rms(s.subarray(i, i + FRAME)) > SILENCE_LEVEL) voiced++;
  return n ? voiced / n : 0;
}

export class Voiceprint {
  constructor(private embed: Embed, private saved: SavedVoice, private strictness: Strictness = "normal") {}

  /** Learn a voice from a recording. Throws a message for the user if the recording isn't good enough. */
  static learn(embed: Embed, recording: Int16Array): SavedVoice {
    const heard = windows(recording).filter((w) => speechShare(w) >= MIN_WINDOW_SPEECH);
    if (heard.length < MIN_WINDOWS) throw new Error("I didn't hear enough speech. Read the sentences at your normal volume.");
    const vectors = heard.map((w) => normalise(embed(toFloat(w))));
    const average = (list: number[][]) => normalise(list[0].map((_, i) => list.reduce((s, v) => s + v[i], 0)));
    // Compare each part with all the others: an average of two voices would look a little like both.
    // The user's parts match at least 70% of the recording; in a half-and-half mix, nothing does.
    const matchesMost = (v: number[]) => vectors.filter((o) => dot(v, o) >= SAME_VOICE).length >= vectors.length * 0.7;
    const mine = vectors.filter(matchesMost);
    if (mine.length < vectors.length * 0.75) throw new Error("I heard more than one voice, or music. Try again somewhere quieter.");
    const mean = average(mine);
    const scores = mine.map((v) => dot(v, mean)).sort((a, b) => a - b);
    const low = scores[Math.floor((scores.length - 1) * 0.1)];
    // Well below the user's own weakest scores, as music lowers them; other voices are nearly always under 0.45.
    return { mean, threshold: Math.min(0.5, Math.max(0.4, low - 0.25)) };
  }

  /** Similarity to the user's voice: about 0 for music or strangers, 0.6 to 0.9 for the user. */
  score(samples: Int16Array): number {
    const speech = trimSilence(samples);
    if (speech.length < MIN_PHRASE) return 0;
    return dot(normalise(this.embed(toFloat(speech))), this.saved.mean);
  }

  isUser(samples: Int16Array, kind: MatchKind): boolean {
    const speech = trimSilence(samples);
    const short = speech.length < RATE; // under a second
    const limit = this.saved.threshold + STRICTER[this.strictness] - Math.max(EASIER[kind], short ? EASIER.short : 0);
    return this.score(speech) >= limit;
  }

  /** True if the user's voice is anywhere in a longer stretch, such as "Hey Claude" in the middle of a song. */
  contains(samples: Int16Array, kind: MatchKind): boolean {
    return windows(samples).some((w) => this.isUser(w, kind));
  }
}
