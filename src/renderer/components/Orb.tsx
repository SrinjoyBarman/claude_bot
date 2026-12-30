import type { OrbState } from "../../shared/types";

const LABEL: Record<OrbState, string> = {
  idle: "Ready",
  listening: "Listening…",
  transcribing: "Got it…",
  thinking: "Working…",
  speaking: "Speaking",
  confirm: "Needs your OK",
  paused: "Paused",
  error: "Error",
};

export function Orb({ state, level, onClick, small }: { state: OrbState; level: number; onClick?: () => void; small?: boolean }) {
  const scale = state === "listening" ? 1 + Math.min(0.35, level * 0.6) : 1;
  return (
    <button className={`orb orb-${state} ${small ? "orb-small" : ""}`} onClick={onClick} title={LABEL[state]} aria-label={LABEL[state]}>
      <span className="orb-core" style={{ transform: `scale(${scale})` }} />
      <span className="orb-ring" />
    </button>
  );
}

export const orbLabel = (s: OrbState, wakeWord?: string) => (s === "idle" && wakeWord ? `Say "${wakeWord}…"` : LABEL[s]);
