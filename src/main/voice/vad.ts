import { rms } from "./wav.js";

const WINDOW = 250; // frames (~8 s at 32 ms) used to estimate the background level
const FLOOR_PERCENTILE = 0.1;
const MIN_THRESHOLD = 0.012;
const OVER_NOISE = 2.5; // speech must be ~8 dB above the background

/**
 * Energy-based voice activity detector.
 *
 * The background level is the 10th percentile of the last ~8 s of frame levels: even during speech, the gaps
 * between words are quiet, so this tracks the room — including a room that gets louder (people talking, music),
 * which a floor that only adapts during "silence" never learns, leaving the detector stuck in "speaking".
 * Frames are 16 kHz mono Int16 (any length; ~32 ms recommended).
 */
export class EnergyVad {
  speaking = false;
  private lastVoiceAt = 0;
  private speechMs = 0;
  private levels: number[] = [];
  /** Extra floor for "voiced": set from the speaker's own loudness so quieter background voices count as a pause. */
  speakerFloor = 0;

  constructor(public silenceMs: number) {}

  reset(): void {
    this.speakerFloor = 0;
    this.speaking = false;
    this.lastVoiceAt = 0;
    this.speechMs = 0;
  }

  /** Start from another detector's view of the background (e.g. the always-on wake listener's). */
  copyBackground(other: EnergyVad): void {
    this.levels = other.levels.slice();
  }

  /** Returns the event this frame produced. */
  push(frame: Int16Array, now = Date.now()): "speech_start" | "speech_end" | null {
    const level = rms(frame);
    const frameMs = (frame.length / 16000) * 1000;
    this.levels.push(level);
    if (this.levels.length > WINDOW) this.levels.shift();
    const voiced = level > this.threshold;
    if (voiced) {
      this.lastVoiceAt = now;
      this.speechMs += frameMs;
      if (!this.speaking && this.speechMs >= 90) {
        this.speaking = true;
        return "speech_start";
      }
    } else if (!this.speaking) {
      this.speechMs = Math.max(0, this.speechMs - frameMs);
    }
    if (this.speaking && now - this.lastVoiceAt > this.silenceMs) {
      this.speaking = false;
      this.speechMs = 0;
      return "speech_end";
    }
    return null;
  }

  /** Estimated background level (RMS, 0..1). */
  get level(): number {
    if (!this.levels.length) return 0.004;
    const sorted = this.levels.slice().sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * FLOOR_PERCENTILE)];
  }

  get threshold(): number {
    return Math.max(MIN_THRESHOLD, this.level * OVER_NOISE, this.speakerFloor);
  }
}
