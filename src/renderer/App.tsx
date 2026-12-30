import { Fragment, useEffect, useRef, useState } from "react";
import type { ChatItem, ConfirmRequest, ConversationMeta, JobInfo, PanelView, StatusInfo } from "../shared/types";
import { currentSteps, dayLabel, nextListening, orbLabel, showListeningView, type Listening } from "./panelState";
import { Header } from "./components/Header";
import { Sidebar } from "./components/Sidebar";
import { Home } from "./components/Home";
import { ListeningStrip, ListeningView } from "./components/ListeningView";
import { WorkingCard } from "./components/WorkingCard";
import { Composer } from "./components/Composer";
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
  const [listening, setListening] = useState<Listening>({ orb: "idle", fresh: false });
  const [level, setLevel] = useState(0);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [confirms, setConfirms] = useState<ConfirmRequest[]>([]);
  const [jobs, setJobs] = useState<JobInfo[]>([]);
  const [view, setView] = useState<View>("chat");
  const [month, setMonth] = useState(thisMonth());
  const [status, setStatus] = useState<StatusInfo | null>(null);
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
      window.bot.on("orb:state", (s) => setListening((prev) => nextListening(prev, s))),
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

  const send = (text: string) => {
    void window.bot.send(text);
    setView("chat");
  };
  const newChat = () => {
    void window.bot.reset();
    setView("chat");
  };

  const { orb } = listening;
  const userName = status?.userName ?? "";
  const hero = showListeningView(listening, view, confirms.length);
  const hearing = orb === "listening" || orb === "transcribing";
  // The card lists the steps while Claude works; afterwards they are rows in the conversation.
  const working = activity && (orb === "thinking" || confirms.length > 0) ? activity : null;
  const steps = working ? currentSteps(items) : [];
  const rows = steps.length ? items.filter((it) => !steps.some((s) => s.id === it.id)) : items;

  // Keep the end of the conversation in view, also when the listening strip or a job takes some of its space.
  useEffect(() => {
    if (view === "chat") scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [view, items, confirms, working?.text, hero, hearing, jobs.length]);
  useEffect(() => {
    if (view !== "chat") scroller.current?.scrollTo({ top: 0 });
  }, [view]);

  return (
    <div className="panel">
      <Header orb={orb} label={working && orb === "thinking" ? `${working.text} · ${elapsed}s` : orbLabel(orb)} view={view} onView={setView} onNewChat={newChat} />

      {micError && <div className="note warn">{micError}</div>}

      <div className="panel-main">
        {view !== "chat" && <Sidebar view={view} onView={setView} onNewChat={newChat} userName={userName} />}
        <div className="panel-body" ref={scroller}>
          {hero && <ListeningView orb={orb} level={level} />}
          {view === "chat" && !hero && (
            <>
              {!items.length && !confirms.length && <Home userName={userName} wakeWord={status?.wakeWord ?? "Hey Claude"} earlier={earlier} onSend={send} onHistory={() => setView("history")} />}
              {rows.map((it, i) => {
                const day = dayLabel(it.ts);
                return (
                  <Fragment key={it.id}>
                    {(i === 0 || dayLabel(rows[i - 1].ts) !== day) && <div className="day-divider">{day}</div>}
                    <ChatRow item={it} />
                  </Fragment>
                );
              })}
              {working && <WorkingCard text={working.text} elapsed={elapsed} steps={steps} waiting={confirms.length > 0} />}
              {confirms.map((c) => <ConfirmCard key={c.id} req={c} />)}
            </>
          )}
          {view === "history" && <History onContinued={() => setView("chat")} />}
          {view === "finance" && <FinanceDashboard month={month} onMonth={setMonth} />}
          {view === "settings" && <Settings status={status} screenshotsUntil={screenshotsUntil} />}
        </div>
      </div>

      <Jobs jobs={jobs} />
      {hearing && !hero && <ListeningStrip orb={orb} level={level} />}
      <Composer orb={orb} paused={paused} status={status} onSend={send} />
    </div>
  );
}
