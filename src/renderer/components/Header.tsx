import type { OrbState, PanelView } from "../../shared/types";
import { Burst, Icon } from "./Icons";

interface Props {
  orb: OrbState;
  label: string;
  view: PanelView;
  onView: (v: PanelView) => void;
  onNewChat: () => void;
}

export function Header({ orb, label, view, onView, onNewChat }: Props) {
  const sidebar = view !== "chat";
  return (
    <header className="panel-head">
      <Burst size={26} />
      <div className="title">Claude</div>
      <div className={`pill state-${orb}`} title={label} role="status">
        <span className="dot" />
        <span className="pill-text">{label}</span>
      </div>
      <span className="spacer" />
      <button className="head-btn" title="New conversation" aria-label="New conversation" onClick={onNewChat}><Icon name="sparkle" /></button>
      <button className={`head-btn ${sidebar ? "active" : ""}`} title={sidebar ? "Hide sidebar" : "Show sidebar"} aria-label={sidebar ? "Hide sidebar" : "Show sidebar"} onClick={() => onView(sidebar ? "chat" : "history")}><Icon name="sidebar" /></button>
      <button className="head-btn" title="Open settings" aria-label="Open settings" onClick={() => onView("settings")}><Icon name="settings" /></button>
      <button className="head-btn plain" title="Hide (it also hides itself when idle)" aria-label="Hide" onClick={() => void window.bot.hide()}><Icon name="close" /></button>
    </header>
  );
}
