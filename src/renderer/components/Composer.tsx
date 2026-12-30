import { useState } from "react";
import type { OrbState, StatusInfo } from "../../shared/types";
import { isBusy, modelLabel, orbLabel } from "../panelState";
import { Icon } from "./Icons";

export function Composer({ orb, paused, status, onSend }: { orb: OrbState; paused: boolean; status: StatusInfo | null; onSend: (text: string) => void }) {
  const [text, setText] = useState("");
  const listening = orb === "listening";
  const busy = isBusy(orb);
  const submit = () => {
    if (text.trim()) {
      onSend(text);
      setText("");
    } else if (listening) void window.bot.finishListening();
  };
  const idleLabel = paused ? "Listening off" : status?.wakeMode === "hotkey-only" ? "⌥Space to talk" : orbLabel("idle", status?.wakeWord);

  return (
    <footer className="panel-foot">
      <div className="composer">
        <input className="composer-input" aria-label="Message Claude" placeholder="Message Claude…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && text.trim() && submit()} />
        {busy ? (
          <button className="round-btn stop" title="Stop (Esc)" aria-label="Stop" onClick={() => void window.bot.stop()}><Icon name="stop" /></button>
        ) : (
          <button className="round-btn" title="Talk (⌘⇧Space or ⌥Space)" aria-label="Talk" onClick={() => void window.bot.listen()}><Icon name="mic" /></button>
        )}
        <button className="round-btn send" title={listening && !text.trim() ? "Send what you said (⌘⇧Space or ⌥Space)" : "Send"} aria-label="Send" disabled={!text.trim() && !listening} onClick={submit}><Icon name="send" /></button>
      </div>
      <div className="status-row">
        {busy || orb === "transcribing" ? (
          <span className={`listen-state state-${orb}`}><span className="dot" />{orbLabel(orb)}</span>
        ) : (
          <button className={`listen-state state-${paused ? "paused" : "idle"}`} title={paused ? "Resume listening" : "Pause listening"} aria-pressed={paused} onClick={() => void window.bot.pause(!paused)}>
            <span className="dot" />
            {idleLabel}
            <span className="listen-action">{paused ? "Turn on" : "Pause"}</span>
          </button>
        )}
        {status?.model && <span className="model" title="Change it in ~/.claude_bot/settings.json">{modelLabel(status.model)}</span>}
      </div>
    </footer>
  );
}
