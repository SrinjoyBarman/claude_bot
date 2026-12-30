import { useEffect, useRef, useState } from "react";
import type { ChatItem, ConfirmRequest, ConversationMeta, JobInfo, OrbState, PanelView, StatusInfo } from "../shared/types";
import { Orb, orbLabel } from "./components/Orb";
import { ChatRow } from "./components/ChatRow";
import { History } from "./components/History";
import { ConfirmCard } from "./components/ConfirmCard";
import { Jobs } from "./components/Jobs";
import { Settings } from "./components/Settings";
import { FinanceDashboard } from "./finance/FinanceDashboard";
import { startMic } from "./mic";

type View = PanelView;
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export function App() {
  const [orb, setOrb] = useState<OrbState>("idle");
  const [level, setLevel] = useState(0);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [confirms, setConfirms] = useState<ConfirmRequest[]>([]);
  const [jobs, setJobs] = useState<JobInfo[]>([]);
  const [view, setView] = useState<View>("chat");
  const [month, setMonth] = useState(thisMonth());
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [text, setText] = useState("");
  const [micError, setMicError] = useState("");
  const [paused, setPaused] = useState(false);
  const [screenshotsUntil, setScreenshotsUntil] = useState<number | null>(null);
  const [earlier, setEarlier] = useState(0);
  const [activity, setActivity] = useState<{ text: string; since: number } | null>(null);
  const [, tick] = useState(0);
  // Re-render every second while working so the elapsed time counts up.
  useEffect(() => {
    if (!activity) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [activity]);
  const elapsed = activity ? Math.max(0, Math.round((Date.now() - activity.since) / 1000)) : 0;
  const scroller = useRef<HTMLDivElement>(null);

  // How many saved conversations there are besides the current one (for the "Earlier" link).
  const loadEarlier = () => void window.bot.listConversations().then((l: ConversationMeta[]) => setEarlier(l.filter((c) => !c.current).length));

  // Any mouse movement, click, scroll or key press in the panel keeps it open (main hides it when idle).
  useEffect(() => {
    let last = 0;
    const ping = () => {
      const now = Date.now();
      if (now - last > 1000) {
        last = now;
        window.bot.activity();
      }
    };
    const events = ["mousemove", "mousedown", "wheel", "keydown", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, ping, { capture: true, passive: true }));
    return () => events.forEach((e) => window.removeEventListener(e, ping, { capture: true }));
  }, []);

  useEffect(() => {
    if (!new URLSearchParams(location.search).has("nomic")) void startMic(setMicError);
    const offs = [
      window.bot.on("orb:state", setOrb),
      window.bot.on("activity", setActivity),
      window.bot.on("audio:level", setLevel),
      window.bot.on("chat:item", (it) =>
        setItems((prev) => {
          const i = prev.findIndex((p) => p.id === it.id);
          if (i >= 0) {
            const copy = prev.slice();
            copy[i] = it;
            return copy;
          }
          return [...prev.slice(-80), it];
        }),
      ),
      window.bot.on("chat:delta", ({ id, delta }) => setItems((prev) => prev.map((p) => (p.id === id && p.kind === "assistant" ? { ...p, text: p.text + delta } : p)))),
      window.bot.on("chat:reset", () => setItems([])),
      window.bot.on("chat:load", (loaded) => {
        setItems(loaded);
        setView("chat");
      }),
      window.bot.on("conversations:changed", loadEarlier),
      window.bot.on("confirm:request", (r) => {
        setConfirms((c) => [...c, r]);
        setView("chat");
      }),
      window.bot.on("confirm:resolved", ({ id }) => setConfirms((c) => c.filter((x) => x.id !== id))),
      window.bot.on("jobs:update", setJobs),
      window.bot.on("ui:show", setView),
      window.bot.on("finance:open", ({ month: m }) => {
        setMonth(m);
        setView("finance");
      }),
      window.bot.on("status:update", setStatus),
      window.bot.on("voice:paused", setPaused),
      window.bot.on("screenshots:until", setScreenshotsUntil),
    ];
    void window.bot.getStatus().then(setStatus);
    loadEarlier();
    return () => offs.forEach((off) => off());
  }, []);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [items, confirms, activity?.text]);

  const submit = () => {
    if (!text.trim()) return;
    void window.bot.send(text);
    setText("");
    setView("chat");
  };

  return (
    <div className="panel">
      <header className="panel-head">
        <Orb state={orb} level={level} small onClick={() => window.bot.listen()} />
        <div className="head-title">
          <div className="title">Claude</div>
          <div className="subtitle">
            {activity && orb === "thinking" ? `${activity.text} · ${elapsed}s` : orbLabel(orb, status?.wakeWord)}
            {!activity && status && status.wakeMode === "hotkey-only" ? " · ⌥Space to talk" : ""}
          </div>
        </div>
        <nav className="tabs">
          <button className={view === "chat" ? "active" : ""} onClick={() => setView("chat")} title="Conversation">💬</button>
          <button className={view === "history" ? "active" : ""} onClick={() => setView("history")} title="Earlier conversations">🕘</button>
          <button className={view === "finance" ? "active" : ""} onClick={() => setView("finance")} title="Expenses">₹</button>
          <button className={view === "settings" ? "active" : ""} onClick={() => setView("settings")} title="Settings">⚙︎</button>
        </nav>
        <button className="icon-btn" title="Hide (it also hides itself when idle)" onClick={() => void window.bot.hide()}>×</button>
      </header>

      {micError && <div className="note warn">{micError}</div>}

      <div className="panel-body" ref={scroller}>
        {view === "chat" && (
          <>
            {earlier > 0 && (
              <button className="earlier-link" onClick={() => setView("history")}>
                ‹ Earlier conversations ({earlier})
              </button>
            )}
            {!items.length && !confirms.length && (
              <div className="empty">
                <p>Say <strong>"{status?.wakeWord ?? "Hey Claude"}, …"</strong> or press <strong>⌘⇧Space</strong> or <strong>⌥Space</strong>.</p>
                <ul>
                  <li>check my emails</li>
                  <li>assign the coding tasks in this sprint to Copilot</li>
                  <li>give the frontend tickets to Claude</li>
                  <li>add 2000 rupees for groceries</li>
                  <li>how am I doing this month?</li>
                </ul>
              </div>
            )}
            {items.map((it) => <ChatRow key={it.id} item={it} />)}
            {confirms.map((c) => <ConfirmCard key={c.id} req={c} />)}
            {activity && orb === "thinking" && (
              <div className="working" aria-live="polite">
                <span className="working-dots"><i /><i /><i /></span>
                <span className="working-text">{activity.text}</span>
                <span className="working-time">{elapsed}s</span>
              </div>
            )}
          </>
        )}
        {view === "history" && <History onContinued={() => setView("chat")} />}
        {view === "finance" && <FinanceDashboard month={month} onMonth={setMonth} />}
        {view === "settings" && <Settings status={status} screenshotsUntil={screenshotsUntil} />}
      </div>

      <Jobs jobs={jobs} />

      <footer className="panel-foot">
        <input className="input" placeholder="Type a command…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
        {orb === "listening" && (
          <button className="btn primary" onClick={() => void window.bot.finishListening()} title="Send what you said (⌘⇧Space or ⌥Space)">
            Send
          </button>
        )}
        {orb === "thinking" || orb === "speaking" || orb === "listening" || orb === "confirm" ? (
          <button className="btn danger" onClick={() => window.bot.stop()} title="Stop (Esc)">Stop</button>
        ) : (
          <button
            className="btn"
            title={paused ? "Resume listening" : "Pause listening"}
            onClick={() => void window.bot.pause(!paused)}
          >
            {paused ? "▶︎" : "⏸"}
          </button>
        )}
        <button className="btn" title="New conversation" onClick={() => window.bot.reset()}>↺</button>
      </footer>
    </div>
  );
}
