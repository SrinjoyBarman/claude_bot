import { safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { dataDir, type Settings } from "../config.js";
import { expandHome } from "../util.js";
import { Voiceprint, type Embed, type SavedVoice } from "./voiceprint.js";

interface Extractor {
  createStream(): { acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void; inputFinished(): void };
  compute(stream: unknown, externalBuffer: boolean): Float32Array;
}
type Stored = SavedVoice & { model: string };

/** The user's saved voice: encrypted on disk with the macOS Keychain. The recording itself is never saved. */
export class VoiceprintStore {
  private embed: Embed | null = null;
  private problem = "";
  private saved: Stored | null = null;
  private readonly file = path.join(dataDir(), "voiceprint.bin");
  private readonly model: string;

  constructor(private settings: Settings["voiceprint"]) {
    this.model = expandHome(settings.model);
  }

  async init(): Promise<void> {
    if (!this.settings.enabled) return void (this.problem = "turned off in settings.json");
    if (!fs.existsSync(this.model)) return void (this.problem = "voice model missing: run npm run setup");
    try {
      const name = "sherpa-onnx-node"; // optional dependency, so not resolved at build time
      const mod = (await import(name)) as { default?: unknown };
      const { SpeakerEmbeddingExtractor } = (mod.default ?? mod) as { SpeakerEmbeddingExtractor: new (c: object) => Extractor };
      const extractor = new SpeakerEmbeddingExtractor({ model: this.model, numThreads: 2, debug: false });
      this.embed = (samples) => {
        const stream = extractor.createStream();
        stream.acceptWaveform({ sampleRate: 16_000, samples });
        stream.inputFinished();
        return extractor.compute(stream, false); // Electron doesn't allow external buffers
      };
    } catch (e) {
      this.problem = `voice library didn't load: run npm install (${(e as Error).message.slice(0, 120)})`;
      return;
    }
    if (!fs.existsSync(this.file)) return;
    try {
      const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(this.file));
      const saved = JSON.parse(result) as Stored;
      if (saved.model === path.basename(this.model)) this.saved = saved;
      else this.problem = "the voice model changed: teach your voice again";
    } catch {
      this.problem = "couldn't read your saved voice: teach it again";
    }
  }

  /** The voice to listen for, or null to listen to everyone. */
  get voice(): Voiceprint | null {
    return this.embed && this.saved ? new Voiceprint(this.embed, this.saved, this.settings.strictness) : null;
  }

  status(): { available: boolean; taught: boolean; detail: string } {
    const taught = Boolean(this.embed && this.saved);
    return { available: Boolean(this.embed), taught, detail: taught ? "listening to your voice only" : this.problem || "not set up: listening to everyone" };
  }

  async teach(recording: Int16Array): Promise<void> {
    if (!this.embed) throw new Error(this.problem);
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("The macOS Keychain isn't available, so your voice can't be saved safely.");
    const saved: Stored = { ...Voiceprint.learn(this.embed, recording), model: path.basename(this.model) };
    fs.writeFileSync(this.file, await safeStorage.encryptStringAsync(JSON.stringify(saved)), { mode: 0o600 });
    this.saved = saved;
    this.problem = "";
  }

  remove(): void {
    fs.rmSync(this.file, { force: true });
    this.saved = null;
  }
}
