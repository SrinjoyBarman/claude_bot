import type { OrbState } from "../../shared/types";
import { orbLabel } from "../panelState";
import { Icon } from "./Icons";

const BARS = [0.2, 0.35, 0.7, 0.4, 0.3, 0.55, 1, 0.65, 0.3];

/** Bars that follow the microphone level (0..1). */
export function Waveform({ level, flip }: { level: number; flip?: boolean }) {
  const bars = flip ? [...BARS].reverse() : BARS;
  return (
    <span className="waveform" aria-hidden="true">
      {bars.map((b, i) => <i key={i} style={{ transform: `scaleY(${Math.min(1, 0.12 + b * (0.25 + level * 1.4))})` }} />)}
    </span>
  );
}

export function ListeningView({ orb, level }: { orb: OrbState; level: number }) {
  const listening = orb === "listening";
  return (
    <div className="listening">
      <div className="listening-row">
        <Waveform level={listening ? level : 0} />
        <button className="mic-orb" title="Send what you said" aria-label="Send what you said" disabled={!listening} onClick={() => void window.bot.finishListening()}>
          <span className="mic-glow" style={{ transform: `scale(${listening ? 1 + Math.min(0.2, level * 0.4) : 1})` }} />
          <Icon name="mic" size={44} />
        </button>
        <Waveform level={listening ? level : 0} flip />
      </div>
      <h1>{orbLabel(orb)}</h1>
      <p className="home-sub">{listening ? "Go ahead, I'm listening." : "One moment."}</p>
      {listening && (
        <button className="btn stop-listening" onClick={() => void window.bot.stop()}>
          <Icon name="stop" size={16} />
          Stop listening
          <kbd>Esc</kbd>
        </button>
      )}
    </div>
  );
}

/** Listening for a follow-up or an approval, without covering the conversation. */
export function ListeningStrip({ orb, level }: { orb: OrbState; level: number }) {
  return (
    <div className="listening-strip">
      <Icon name="mic" size={16} />
      <span>{orbLabel(orb)}</span>
      <Waveform level={orb === "listening" ? level : 0} />
    </div>
  );
}
