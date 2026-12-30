import type { PanelView } from "../../shared/types";
import { Icon, type IconName } from "./Icons";

const TABS: { view: PanelView; label: string; title: string; icon: IconName }[] = [
  { view: "chat", label: "Chat", title: "Conversation", icon: "chat" },
  { view: "history", label: "History", title: "Earlier conversations", icon: "history" },
  { view: "finance", label: "Expenses", title: "Expenses", icon: "wallet" },
  { view: "settings", label: "Settings", title: "Settings", icon: "settings" },
];

export function Sidebar({ view, onView, onNewChat, userName }: { view: PanelView; onView: (v: PanelView) => void; onNewChat: () => void; userName: string }) {
  return (
    <aside className="sidebar">
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.view} className={view === t.view ? "active" : ""} aria-current={view === t.view ? "page" : undefined} title={t.title} aria-label={t.label} onClick={() => onView(t.view)}>
            <Icon name={t.icon} />
          </button>
        ))}
      </nav>
      <button className="new-chat" title="New chat" aria-label="New chat" onClick={onNewChat}><Icon name="plus" /></button>
      {userName && <span className="initial" title={userName}>{userName[0].toUpperCase()}</span>}
    </aside>
  );
}
