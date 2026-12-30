import { useEffect, useRef, useState } from "react";
import type { ChatItem, ConversationMeta } from "../../shared/types";
import { dayLabel, fmtTime, searchConversations } from "../panelState";
import { ChatRow } from "./ChatRow";
import { Icon } from "./Icons";

type Detail = ConversationMeta & { items: ChatItem[]; current: boolean };

/** Earlier conversations: browse by day, read one, continue it or delete it. */
export function History({ onContinued }: { onContinued: () => void }) {
  const [list, setList] = useState<ConversationMeta[] | null>(null);
  const [open, setOpen] = useState<Detail | null>(null);
  const [query, setQuery] = useState("");
  /** The conversation whose "…" button was clicked. */
  const [menu, setMenu] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);

  const load = () => void window.bot.listConversations().then((l: ConversationMeta[]) => setList(l));
  useEffect(() => {
    load();
    return window.bot.on("conversations:changed", load);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (open) {
    return (
      <div className="history-detail">
        <div className="history-bar">
          <button className="btn" onClick={() => setOpen(null)}>‹ Back</button>
          <span className="spacer" />
          {!open.current && (
            <button className="btn primary" onClick={() => void window.bot.resumeConversation(open.id).then(onContinued)}>
              Continue
            </button>
          )}
          <button
            className="btn"
            title="Delete this conversation"
            aria-label="Delete this conversation"
            onClick={() => void window.bot.deleteConversation(open.id).then(() => setOpen(null))}
          >
            <Icon name="trash" size={16} />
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

  const found = searchConversations(list, query);
  return (
    <div className="history">
      <h2>History</h2>
      <label className="search">
        <Icon name="search" size={17} />
        <input ref={search} aria-label="Search conversations" placeholder="Search conversations…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <kbd>⌘K</kbd>
      </label>
      {!found.length && <div className="muted">No conversations match "{query}".</div>}
      {found.map((c, i) => {
        const day = dayLabel(c.updatedAt);
        return (
          <div key={c.id}>
            {(i === 0 || dayLabel(found[i - 1].updatedAt) !== day) && <div className="history-day">{day}</div>}
            <div className={`history-item ${c.current ? "current" : ""}`}>
              <button className="history-row" onClick={() => void window.bot.getConversation(c.id).then((d: Detail | null) => d && setOpen(d))}>
                <span className="round-icon"><Icon name="chat" size={16} /></span>
                <span className="history-row-main">
                  <span className="history-row-title">{c.title}</span>
                  <span className="history-row-sub">{c.current ? "Current · " : ""}{c.count} {c.count === 1 ? "message" : "messages"}</span>
                </span>
                {menu !== c.id && <time>{fmtTime(c.updatedAt)}</time>}
              </button>
              {menu === c.id && <button className="btn danger" onClick={() => void window.bot.deleteConversation(c.id).then(() => setMenu(null))}>Delete</button>}
              <button className="icon-btn" title={menu === c.id ? "Close" : "More"} aria-label={menu === c.id ? "Close" : "More"} aria-expanded={menu === c.id} onClick={() => setMenu(menu === c.id ? null : c.id)}>
                <Icon name={menu === c.id ? "close" : "more"} size={16} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const fmtDateTime = (ts: number) => new Date(ts).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
