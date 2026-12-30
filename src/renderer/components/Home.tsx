import { Icon, type IconName } from "./Icons";

const SUGGESTIONS: { icon: IconName; label: string; command: string }[] = [
  { icon: "mail", label: "Check my email", command: "Check my emails" },
  { icon: "code", label: "Assign coding tasks", command: "Assign the coding tasks in this sprint to Copilot" },
  { icon: "calendar", label: "Check my calendar", command: "What's on my calendar today?" },
  { icon: "bars", label: "How's my month?", command: "How am I doing this month?" },
];

/** The empty conversation. */
export function Home({ userName, wakeWord, earlier, onSend, onHistory }: { userName: string; wakeWord: string; earlier: number; onSend: (text: string) => void; onHistory: () => void }) {
  return (
    <div className="empty home">
      <Wave />
      <h1>Hey {userName || "there"}! 👋</h1>
      <p className="home-sub">How can I help you today?</p>
      <div className="suggestions">
        {SUGGESTIONS.map((s) => (
          <button key={s.label} className="suggestion" title={`Ask: ${s.command}`} onClick={() => onSend(s.command)}>
            <Icon name={s.icon} />
            {s.label}
          </button>
        ))}
      </div>
      <p className="home-hint">Say <strong>"{wakeWord}, …"</strong> or press <strong>⌘⇧Space</strong> or <strong>⌥Space</strong>.</p>
      {earlier > 0 && (
        <button className="earlier-link" onClick={onHistory}>
          <Icon name="history" size={15} />
          Earlier conversations ({earlier})
        </button>
      )}
    </div>
  );
}

function Wave() {
  return (
    <svg className="home-wave" viewBox="0 0 320 130" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="wave" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a855f7" stopOpacity=".75" />
          <stop offset="1" stopColor="#6d28d9" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M0 118C45 108 62 52 112 54s52 30 88 2 44-48 74-46 34 26 46 34v86H0Z" fill="url(#wave)" />
      <path d="M40 124C100 116 118 72 168 76s70-20 152-14v68H40Z" fill="url(#wave)" />
    </svg>
  );
}
