import { useEffect, useState } from "react";
import type { ChatItem, ConversationMeta } from "../../shared/types";
import { ChatRow } from "./ChatRow";

type Detail = ConversationMeta & { items: ChatItem[]; current: boolean };

/** Earlier conversations: browse by day, read one, continue it or delete it. */
export function History({ onContinued }: { onContinued: () => void }) {
  const [list, setList] = useState<ConversationMeta[] | null>(null);
  const [open, setOpen] = useState<Detail | null>(null);

  const load = () => void window.bot.listConversations().then((l: ConversationMeta[]) => setList(l));
  useEffect(() => {
    load();
    return window.bot.on("conversations:changed", load);
  }, []);

  if (open) {
    return (
      <div className="history-detail">
        <div className="history-bar">
          <button className="btn" onClick={() => setOpen(null)}>‹ All conversations</button>
          <span className="spacer" />
          {!open.current && (
            <button className="btn primary" onClick={() => void window.bot.resumeConversation(open.id).then(onContinued)}>
              Continue this conversation
            </button>
          )}
          <button
            className="btn"
            title="Delete this conversation"
            onClick={() => void window.bot.deleteConversation(open.id).then(() => setOpen(null))}
          >
            🗑
          </button>
        </div>
        <div className="history-title">
          {open.title}
          <div className="muted small">{fmtDateTime(open.startedAt)}{open.current ? " · current conversation" : ""}</div>
        </div>
        {open.items.map((it) => <ChatRow key={it.id} item={it} />)}
      </div>
    );
  }

  if (!list) return <div className="muted small">Loading…</div>;
  if (!list.length) return <div className="empty"><p>No conversations yet. They are saved here automatically.</p></div>;

  let lastDay = "";
  return (
    <div className="history">
      {list.map((c) => {
        const day = dayLabel(c.updatedAt);
        const header = day !== lastDay ? <div className="history-day">{day}</div> : null;
        lastDay = day;
        return (
          <div key={c.id}>
            {header}
            <button className="history-row" onClick={() => void window.bot.getConversation(c.id).then((d: Detail | null) => d && setOpen(d))}>
              <span className="history-row-title">{c.title}</span>
              <span className="muted small">
                {c.current ? "current · " : ""}
                {fmtTime(c.updatedAt)} · {c.count} {c.count === 1 ? "message" : "messages"}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yest = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const fmtDateTime = (ts: number) => new Date(ts).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
