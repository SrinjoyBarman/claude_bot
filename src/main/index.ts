import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, screen, session, shell, systemPreferences, Tray } from "electron";
import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DIR, dataDir, ensureConfig, loadMcpServers, loadSettings } from "./config.js";
import { getSecret, initSecrets, listSecretFields, setSecret, SECRET_FIELDS } from "./secrets.js";
import { Orchestrator } from "./agent/orchestrator.js";
import { ToolRegistry, type UiBridge } from "./agent/tools.js";
import { ConfirmGate } from "./agent/confirm.js";
import { JobManager } from "./agent/jobs.js";
import { ConversationStore } from "./agent/conversations.js";
import { VoiceController, voiceLog } from "./voice/controller.js";
import { Speaker } from "./voice/tts.js";
import { MediaPauser } from "./voice/media.js";
import { VoiceprintStore } from "./voice/voiceprintStore.js";
import { FinanceStore } from "./finance/store.js";
import { financeTools } from "./finance/tools.js";
import { McpHub } from "./connectors/mcp.js";
import { Calendar } from "./connectors/calendar.js";
import { Contacts } from "./connectors/contacts.js";
import { Gmail } from "./connectors/gmail.js";
import { GoogleAuth } from "./connectors/google.js";
import { Outlook } from "./connectors/outlook.js";
import { ScreenshotAccess } from "./screenshotAccess.js";
import { ComputerUse } from "./connectors/computerUse.js";
import { VsCodeBridge } from "./connectors/vscodeBridge.js";
import { DevFlow } from "./connectors/devflow.js";
import { repoTools } from "./connectors/repos.js";
import type { ConfirmDecision, ConfirmRequest, MainEvents, OrbState, StatusInfo } from "../shared/types.js";
import { localDate, run, truncate } from "./util.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SMOKE = process.argv.includes("--smoke");
const RENDER_CHECK = process.argv.includes("--render-check");
const ASK = (() => {
  const i = process.argv.indexOf("--ask");
  return i >= 0 ? process.argv[i + 1] : null;
})();
const TEACH_MS = 35_000;
const PANEL = { width: 440, height: 660 };

// A copy run with its own config folder (CLAUDE_BOT_HOME, used for testing) gets its own Electron profile,
// so it doesn't collide with the copy you use every day.
if (process.env.CLAUDE_BOT_HOME) app.setPath("userData", path.join(process.env.CLAUDE_BOT_HOME, "electron-profile"));
if (!app.requestSingleInstanceLock()) app.quit();

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let orbState: OrbState = "idle";
let conversations: ConversationStore | null = null;
/** Last time the user did something in the panel (or Claude changed state); drives auto-hide. */
let lastActivity = Date.now();

const ui: UiBridge = {
  emit<K extends keyof MainEvents>(channel: K, payload: MainEvents[K]) {
    if (channel === "chat:item") conversations?.onItem(payload as MainEvents["chat:item"]);
    else if (channel === "chat:delta") conversations?.onDelta((payload as MainEvents["chat:delta"]).id, (payload as MainEvents["chat:delta"]).delta);
    // Anything that needs the user's eyes brings the panel up.
    if (channel === "confirm:request" || channel === "ui:show" || channel === "finance:open") showPanel();
    if (ASK !== null) return logEvent(channel, payload);
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  },
};

/** Least time between two spoken progress updates, and silence after which it says "Still working on it." */
const NARRATE_GAP_MS = 5000;
const HEARTBEAT_MS = 15_000;

function placeWindow(): void {
  if (!win) return;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { x, y, width } = display.workArea;
  win.setBounds({ x: x + width - PANEL.width - 12, y: y + 12, ...PANEL }, false);
}

/** The panel is hidden until Claude is prompted (wake word, hotkey, typed command, approval needed). */
function showPanel(): void {
  lastActivity = Date.now();
  if (!win || win.isDestroyed() || ASK !== null) return;
  if (!win.isVisible()) placeWindow();
  win.showInactive();
}

function hidePanel(): void {
  if (win && !win.isDestroyed() && win.isVisible()) win.hide();
}

function createWindow(): void {
  win = new BrowserWindow({
    ...PANEL,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    show: false,
    backgroundColor: "#00000000",
    // backgroundThrottling off: the hidden panel still captures the microphone for the wake word.
    webPreferences: { preload: path.join(here, "../preload/index.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setContentProtection(true); // keep the panel out of screenshots and screen sharing (see ScreenshotAccess)
  placeWindow();
  if (process.env.VITE_DEV_URL) void win.loadURL(process.env.VITE_DEV_URL);
  else void win.loadFile(path.join(here, "../renderer/index.html"), RENDER_CHECK ? { query: { nomic: "1" } } : undefined);
  win.webContents.on("console-message", (e) => {
    if (e.level === "error" || e.level === "warning") console.log(`[renderer ${e.level}] ${e.message}`);
  });
}

async function main(): Promise<void> {
  ensureConfig();
  await initSecrets();
  const settings = loadSettings();
  if (ASK !== null) settings.speakReplies = false;
  app.dock?.hide();

  // ---- Claude client ------------------------------------------------------------------------
  let client: Anthropic | null = null;
  let clientKey: string | undefined;
  const getClient = () => {
    const key = getSecret("ANTHROPIC_API_KEY");
    if (!client || key !== clientKey) {
      clientKey = key;
      client = key ? new Anthropic({ apiKey: key }) : new Anthropic(); // falls back to `ant auth login`
    }
    return client;
  };

  // ---- core -----------------------------------------------------------------------------------
  const speaker = new Speaker(settings.voice);
  const voice = new VoiceController(settings, getSecret);
  const voiceprint = new VoiceprintStore(settings.voiceprint);
  await voiceprint.init();
  voice.voiceprint = voiceprint.voice;
  const media = new MediaPauser(voiceLog);
  const jobs = new JobManager(ui);
  const gate = new ConfirmGate(ui);
  voice.currentTag = () => gate.currentId;
  const tools = new ToolRegistry();
  conversations = new ConversationStore(path.join(dataDir(), "conversations"));
  const finance = new FinanceStore(path.join(dataDir(), "finance.json"));
  finance.autoRecordSalary();
  setInterval(() => finance.autoRecordSalary() && ui.emit("finance:changed", null), 3_600_000);

  const screenshots = new ScreenshotAccess((until) => {
    if (win && !win.isDestroyed()) win.setContentProtection(until === null);
    ui.emit("screenshots:until", until);
  });
  const cu = new ComputerUse(getClient, settings, (task) => screenshots.whileControlling(task));
  const googleAuth = new GoogleAuth();
  const gmail = new Gmail(googleAuth);
  const calendar = new Calendar(googleAuth);
  const contacts = new Contacts(googleAuth);
  const outlook = new Outlook(settings, cu);
  const bridge = new VsCodeBridge();
  const dev = new DevFlow(settings, jobs, bridge);
  tools.add(...financeTools(finance, settings, ui), ...repoTools(), ...gmail.tools(), ...calendar.tools(), ...contacts.tools(), ...outlook.tools(), ...cu.tools(), ...dev.tools());

  let escRegistered = false;
  const setOrb = (s: OrbState) => {
    if (s === "idle" && voice.paused) s = "paused";
    if (settings.pauseMusic && s === "listening") void media.pause();
    if (s === "idle" || s === "paused" || s === "error") void media.resume();
    orbState = s;
    lastActivity = Date.now();
    voice.busy = s === "thinking" || s === "confirm" || s === "speaking"; // a heard "stop" then stops it
    ui.emit("orb:state", s);
    const active = s !== "idle" && s !== "paused" && s !== "error";
    // Esc is only grabbed globally while Claude is actively doing something.
    if (active && !escRegistered) escRegistered = globalShortcut.register("Escape", () => stopEverything());
    if (!active && escRegistered) {
      globalShortcut.unregister("Escape");
      escRegistered = false;
    }
  };

  let stopped = false; // the user stopped it (Esc, "stop"): no listening after this reply
  let speaking = 0; // a new phrase cuts the last one off, so count: wake detection resumes when all have ended
  const speak = async (text: string) => {
    stopped = false;
    if (!settings.speakReplies) return;
    speaking++;
    voice.suppressWake = true;
    try {
      await speaker.speak(text, (now) => (voice.speakingText = now));
    } finally {
      if (--speaking === 0) {
        voice.suppressWake = false;
        voice.speakingText = "";
      }
    }
  };

  // ---- "what I'm doing now": status line in the panel + short spoken updates for voice requests ----
  let turnStartedAt = 0;
  let lastNarration = { at: 0, text: "" };
  let heartbeat: NodeJS.Timeout | null = null;
  const narrate = (text: string, force = false) => {
    if (!lastCommandByVoice || !settings.speakReplies || !settings.narrateProgress || speaker.speaking || gate.hasPending) return;
    if (!force && (Date.now() - lastNarration.at < NARRATE_GAP_MS || text === lastNarration.text)) return;
    lastNarration = { at: Date.now(), text };
    void speak(text);
  };
  const activity = (text: string | null, spoken?: string) => {
    if (text === null) {
      turnStartedAt = 0;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      ui.emit("activity", null);
      return;
    }
    if (!turnStartedAt) {
      turnStartedAt = Date.now();
      lastNarration = { at: 0, text: "" };
      heartbeat = setInterval(() => {
        if (Date.now() - Math.max(lastNarration.at, turnStartedAt) > HEARTBEAT_MS) narrate("Still working on it.", true);
      }, 1000);
    }
    lastActivity = Date.now(); // keeps the panel open while it works
    ui.emit("activity", { text, since: turnStartedAt });
    if (spoken) narrate(spoken);
  };

  const orchestrator = new Orchestrator(getClient, settings, tools, gate, jobs, ui, {
    setOrb,
    speak,
    activity,
    listenForReply: (kind) => {
      // A follow-up needs no wake word, but only right after a spoken reply to a spoken command, with the panel open.
      const followUpMs = settings.vad.followUpSeconds * 1000;
      if (stopped || voice.isTeaching) return false;
      if (voice.capturing) return true; // the user cut the reply short with ⌥Space and is already talking
      if (kind === "followup" && (!lastCommandByVoice || !settings.speakReplies || followUpMs <= 0 || !win?.isVisible())) return false;
      if (voice.paused) return false; // ⏸: only the shortcut listens
      byShortcut = false;
      setOrb("listening");
      // Drop the first 600 ms: the tail of its own voice is still in the room.
      voice.listenNow(kind === "followup" ? { noSpeechMs: followUpMs, ignoreMs: 600 } : { ignoreMs: 300 });
      return true;
    },
  }, conversations);

  // ---- approvals: ask aloud, then listen for the answer without the wake word ----
  const APPROVAL = "Approve or reject?";
  let repeats = { unclear: 0, silent: 0 };
  const askAloud = async (req: ConfirmRequest, question: string) => {
    if (ASK !== null || SMOKE || RENDER_CHECK) return;
    const waiting = () => gate.currentId === req.id;
    // Let the user, or a progress update, finish first.
    while (waiting() && (voice.capturing || speaker.speaking)) await new Promise((r) => setTimeout(r, 100));
    if (!waiting()) return;
    setOrb("confirm");
    await speak(question);
    if (!waiting() || voice.capturing || voice.paused || !voiceInfo.sttReady) return;
    // The first 600 ms are dropped: the tail of its own voice. A short pause ends the answer.
    voice.listenNow({ noSpeechMs: 10_000, ignoreMs: 600, silenceMs: 1200, maxMs: 12_000 });
  };
  gate.hooks = {
    onAsk: (req) => {
      repeats = { unclear: 0, silent: 0 };
      const what = truncate(req.spoken ?? req.title, 300).replace(/[.?!\s]+$/, "");
      void askAloud(req, `${what}. ${APPROVAL}`);
    },
    onUnclear: (req) => {
      setOrb("confirm");
      if (repeats.unclear++ < 2) void askAloud(req, `Sorry, I didn't catch that. ${APPROVAL}`);
    },
    onSettled: () => {
      speaker.stop();
      voice.cancelListening();
    },
  };

  const stopEverything = () => {
    stopped = true;
    speaker.stop();
    voice.cancelListening();
    orchestrator.cancel();
    for (const j of jobs.running("computer_use")) jobs.cancel(j.id);
    setOrb("idle");
  };

  jobs.onFinished = (job) => {
    if (job.kind !== "claude_code" && job.kind !== "copilot") return;
    const msg = job.status === "ready_for_review" ? `${job.title.split(":")[0]} is ready for review.` : job.status === "needs_attention" ? `${job.title.split(":")[0]} needs your attention.` : "";
    if (!msg) return;
    orchestrator.note(`Background job ${job.id} (${job.title}) finished with status ${job.status}: ${job.detail}`);
    ui.emit("chat:item", { id: `job-${job.id}-${job.status}`, kind: "progress", text: msg, ts: Date.now() });
    if (orbState === "idle") void speak(msg);
  };

  let lastCommandByVoice = false;
  let byShortcut = false; // the current listen was started with the shortcut
  const runCommand = (text: string, voiceInput?: { answers: string | null; trusted: boolean }) => {
    lastCommandByVoice = Boolean(voiceInput);
    if (!gate.hasPending) speaker.stop(); // a new request ends the reply still being read out
    showPanel();
    void orchestrator.handle(text, voiceInput).catch((e) => ui.emit("chat:item", { id: String(Date.now()), kind: "error", text: String(e), ts: Date.now() }));
  };

  // ---- voice ----------------------------------------------------------------------------------
  const voiceInfo = await voice.init();
  voice.on("wake", () => {
    byShortcut = false;
    speaker.stop();
    void run("afplay", ["-v", "0.6", "/System/Library/Sounds/Tink.aiff"]); // "I heard you", even with the panel hidden
    showPanel();
    setOrb("listening");
  });
  voice.on("listening", (on: boolean) => on && setOrb("listening"));
  voice.on("transcribing", () => setOrb("transcribing"));
  voice.on("no-speech", (tag: string | null, someoneElse: boolean) => {
    const req = gate.current;
    if (someoneElse && (byShortcut || req)) {
      ui.emit("chat:item", { id: String(Date.now()), kind: "progress", text: "I didn't recognise your voice. Try again, or press the shortcut a second time to send anyway.", ts: Date.now() });
    }
    if (!req) return void (orbState !== "thinking" && setOrb("idle"));
    setOrb("confirm"); // the card stays open for a click, ⌥Space or the wake word
    if (tag === req.id && repeats.silent++ < 1) void askAloud(req, `I'm waiting for your answer. ${APPROVAL}`);
  });
  voice.on("command", (text: string, tag: string | null, trusted: boolean) => runCommand(text, { answers: tag, trusted }));
  // "Stop" (while listening, working or speaking): stop everything, like Esc, and don't listen for a follow-up.
  voice.on("stop", () => {
    stopEverything();
    void run("afplay", ["-v", "0.5", "/System/Library/Sounds/Pop.aiff"]); // "stopped"
  });
  voice.on("error", (e: Error) => {
    if (gate.hasPending) setOrb("confirm");
    ui.emit("chat:item", { id: String(Date.now()), kind: "error", text: `Voice: ${e.message}`, ts: Date.now() });
  });
  let lastLevel = 0;
  voice.on("level", (l: number) => {
    const now = Date.now();
    if (now - lastLevel > 80 && (orbState === "listening" || orbState === "idle")) {
      lastLevel = now;
      ui.emit("audio:level", l);
    }
  });

  const listenHotkey = () => {
    if (voice.isTeaching) return;
    if (voice.recording) {
      voice.finishNow(); // ⌥Space while listening = "I'm done, send it" (Esc cancels)
      return;
    }
    speaker.stop();
    showPanel();
    setOrb("listening");
    byShortcut = true;
    voice.listenNow();
  };
  for (const key of new Set([settings.hotkey, ...settings.extraHotkeys])) {
    let ok = false;
    try {
      ok = globalShortcut.register(key, listenHotkey);
    } catch {
      /* not a valid shortcut name */
    }
    voiceLog(`hotkey ${key}: ${ok ? "ready" : "NOT available (in use by another app, or misspelt)"}`);
    if (!ok) console.warn(`Could not register hotkey ${key}`);
  }

  // ---- MCP connectors (async; tools appear when ready) ----------------------------------------
  const mcp = new McpHub();
  const mcpReady = mcp.connect(loadMcpServers()).then((t) => {
    tools.add(...t);
    pushStatus();
  });

  async function status(): Promise<StatusInfo> {
    const outlookMode = await outlook.mode();
    const cuStatus = await cu.check();
    return {
      wakeMode: voice.wakeMode,
      wakeWord: settings.wake.requireGreeting ? `Hey ${settings.wake.word}` : settings.wake.word,
      userName: settings.userName,
      model: settings.model,
      sttReady: voiceInfo.sttReady,
      voice: voiceprint.status(),
      connectors: [
        { name: "Claude", ok: Boolean(getSecret("ANTHROPIC_API_KEY")) || fs.existsSync(path.join(os.homedir(), ".config/anthropic")), detail: getSecret("ANTHROPIC_API_KEY") ? "API key set" : "using `ant auth login` profile if present" },
        { name: "Speech", ok: voiceInfo.sttReady, detail: `${voiceInfo.detail}; wake: ${voice.wakeMode}` },
        { name: "Gmail", ...googleAuth.status("gmail") },
        { name: "Google Calendar", ...googleAuth.status("calendar") },
        { name: "Google Contacts", ...googleAuth.status("contacts") },
        { name: "Outlook", ok: outlookMode === "applescript" || cuStatus.ok, detail: outlookMode === "applescript" ? "AppleScript (legacy Outlook)" : `New Outlook → screen control (${cuStatus.detail})` },
        { name: "VS Code", ...bridge.status() },
        ...mcp.status,
      ],
    };
  }
  const pushStatus = () => void status().then((s) => ui.emit("status:update", s));

  // ---- IPC ------------------------------------------------------------------------------------
  ipcMain.on("audio:frame", (_e, buf: ArrayBuffer) => voice.pushFrame(new Int16Array(buf)));
  ipcMain.on("mic:status", (_e, msg: string) => voiceLog(`mic ${msg}`));
  ipcMain.handle("chat:send", (_e, text: string) => runCommand(text));
  ipcMain.handle("confirm:decide", (_e, id: string, d: ConfirmDecision) => gate.decide(id, d));
  ipcMain.handle("ui:hide", () => {
    voice.cancelTeaching();
    hidePanel();
    if (voice.recording) {
      voice.cancelListening(); // closing the panel ends a follow-up; the wake word works again straight away
      setOrb(gate.hasPending ? "confirm" : "idle");
    }
  });
  ipcMain.handle("ui:copy", (_e, text: unknown) => typeof text === "string" && clipboard.writeText(text));
  ipcMain.on("ui:activity", () => (lastActivity = Date.now()));
  ipcMain.handle("conversations:list", () => conversations!.list().map((m) => ({ ...m, current: m.id === conversations!.currentId })));
  ipcMain.handle("conversations:get", (_e, id: string) => {
    const c = conversations!.get(id);
    return c ? { id: c.id, title: c.title, startedAt: c.startedAt, updatedAt: c.updatedAt, count: c.count, items: c.items, current: c.id === conversations!.currentId } : null;
  });
  ipcMain.handle("conversations:resume", (_e, id: string) => orchestrator.resume(id));
  ipcMain.handle("conversations:delete", (_e, id: string) => {
    if (id === conversations!.currentId) orchestrator.reset();
    conversations!.delete(id);
    ui.emit("conversations:changed", null);
  });

  // Auto-hide: once Claude is idle and nothing has happened in the panel for a while, put it away.
  setInterval(() => {
    const idle = orbState === "idle" || orbState === "error" || orbState === "paused";
    if (idle && !gate.hasPending && !voice.isTeaching && !screenshots.allowed && Date.now() - lastActivity > settings.panel.autoHideSeconds * 1000) hidePanel();
  }, 1000);
  ipcMain.handle("voice:listen", () => listenHotkey());
  ipcMain.handle("voice:stop", () => stopEverything());
  ipcMain.handle("voice:finish", () => voice.finishNow());
  const pauseListening = (p: boolean) => {
    voice.setPaused(p);
    ui.emit("voice:paused", p);
    setOrb(p ? "paused" : "idle");
  };
  ipcMain.handle("voice:pause", (_e, p: boolean) => pauseListening(p));
  ipcMain.handle("voiceprint:teach", async () => {
    if (voice.capturing || orbState === "thinking" || orbState === "speaking" || gate.hasPending) throw new Error("Wait until Claude is finished, then try again.");
    speaker.stop();
    if (settings.pauseMusic) void media.pause();
    try {
      const recording = await voice.recordForTeaching(TEACH_MS);
      if (!recording) return "Cancelled.";
      await voiceprint.teach(recording);
      return "Done. I'll listen to your voice only.";
    } finally {
      voice.voiceprint = voiceprint.voice;
      setOrb("idle");
      pushStatus();
    }
  });
  ipcMain.handle("screenshots:allow", (_e, on: boolean) => (on ? screenshots.allow() : screenshots.hide()));
  ipcMain.handle("voiceprint:cancel", () => voice.cancelTeaching());
  ipcMain.handle("voiceprint:remove", () => {
    voiceprint.remove();
    voice.voiceprint = null;
    pushStatus();
  });
  ipcMain.handle("chat:reset", () => orchestrator.reset());
  ipcMain.handle("jobs:cancel", (_e, id: string) => jobs.cancel(id));
  ipcMain.handle("finance:summary", (_e, month: string) => finance.summary(month));
  ipcMain.handle("finance:delete", (_e, id: string) => {
    finance.delete(id);
    ui.emit("finance:changed", null);
  });
  ipcMain.handle("finance:csv", (_e, month: string) => {
    const file = path.join(app.getPath("downloads"), `expenses-${month}.csv`);
    fs.writeFileSync(file, finance.toCsv(month));
    shell.showItemInFolder(file);
    return file;
  });
  ipcMain.handle("settings:get", () => listSecretFields());
  ipcMain.handle("settings:setSecret", (_e, key: string, value: string) => {
    if (!SECRET_FIELDS.some((f) => f.key === key)) throw new Error("unknown setting");
    setSecret(key, value.trim());
    pushStatus();
  });
  ipcMain.handle("status:get", () => status());
  const connectGoogle = async (): Promise<string> => {
    const message = await googleAuth.connect();
    pushStatus();
    return message;
  };
  ipcMain.handle("google:connect", connectGoogle);

  // ---- tray -----------------------------------------------------------------------------------
  tray = new Tray(path.join(app.getAppPath(), "assets", "trayTemplate.png"));
  tray.setToolTip("Claude");
  const buildMenu = () =>
    Menu.buildFromTemplate([
      { label: "Show panel", click: () => showPanel() },
      { label: `Listen now (${settings.hotkey.replace("Alt", "⌥")})`, click: listenHotkey },
      { label: "Pause listening", type: "checkbox", checked: voice.paused, click: (m) => pauseListening(m.checked) },
      { label: "New conversation", click: () => orchestrator.reset() },
      { type: "separator" },
      { label: "Conversations…", click: () => ui.emit("ui:show", "history") },
      { label: "Expense dashboard", click: () => ui.emit("finance:open", { month: localDate().slice(0, 7) }) },
      { label: "Settings & connections…", click: () => ui.emit("ui:show", "settings") },
      {
        label: "Connect Google…",
        click: () =>
          void connectGoogle()
            .then((text) => ui.emit("chat:item", { id: String(Date.now()), kind: "assistant", text, ts: Date.now() }))
            .catch((e) => ui.emit("chat:item", { id: String(Date.now()), kind: "error", text: String(e), ts: Date.now() })),
      },
      { label: "Open config folder", click: () => void shell.openPath(CONFIG_DIR) },
      { type: "separator" },
      { label: "Quit Claude", role: "quit" },
    ]);
  tray.on("click", () => tray?.popUpContextMenu(buildMenu()));
  tray.on("right-click", () => tray?.popUpContextMenu(buildMenu()));

  // ---- window ---------------------------------------------------------------------------------
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");
  if (SMOKE) return smoke(tools, mcpReady, status);
  if (ASK !== null) {
    // Headless: `electron . --ask "add 2000 rupees for groceries"` — writes are auto-rejected.
    await mcpReady;
    // CLAUDE_BOT_TEST_APPROVE=1 approves writes (for test repos only); otherwise every write is rejected.
    const approve = process.env.CLAUDE_BOT_TEST_APPROVE === "1";
    gate.ask = async (title) => {
      console.log(`\n[confirm → ${approve ? "APPROVED (test)" : "rejected"}] ${title}`);
      return approve ? { decision: "approve" } : { decision: "reject", feedback: "headless test mode: writes are disabled" };
    };
    await orchestrator.handle(ASK);
    while (jobs.running().length) await new Promise((r) => setTimeout(r, 1000));
    for (const j of jobs.list()) console.log(`\n[job ${j.id}] ${j.title} → ${j.status}: ${j.detail}${j.costUsd ? ` ($${j.costUsd.toFixed(3)})` : ""}`);
    process.stdout.write("\n");
    conversations.flush();
    app.quit();
    return;
  }
  if (!RENDER_CHECK) {
    const granted = await systemPreferences.askForMediaAccess("microphone").catch(() => false);
    voiceLog(`macOS microphone permission: ${systemPreferences.getMediaAccessStatus("microphone")} (granted=${granted})`);
  }
  createWindow();
  win!.webContents.on("did-finish-load", () => {
    pushStatus();
    setOrb(voice.paused ? "paused" : "idle");
  });
  screen.on("display-metrics-changed", placeWindow);
  if (RENDER_CHECK) {
    win!.webContents.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const collapsed = win!.isVisible() ? "VISIBLE BEFORE ANY PROMPT" : "hidden until prompted ok";
      showPanel();
      await new Promise((r) => setTimeout(r, 500));
      const panel = await win!.webContents.executeJavaScript("[document.querySelector('.panel') ? 'panel ok' : 'NO PANEL', document.querySelectorAll('.conn').length + ' status rows?', document.querySelector('.empty') ? 'empty-state ok' : 'no empty state'].join(', ')");
      await win!.webContents.executeJavaScript("document.querySelector('button[title=\"Show sidebar\"]').click()"); // the tabs are in the sidebar
      await new Promise((r) => setTimeout(r, 300));
      await win!.webContents.executeJavaScript("document.querySelector('.tabs button[title=Expenses]').click()");
      await new Promise((r) => setTimeout(r, 800));
      const fin = await win!.webContents.executeJavaScript("[document.querySelector('.finance-month')?.textContent, document.querySelectorAll('.recharts-pie').length + ' pies', document.querySelectorAll('.entry').length + ' entries'].join(', ')");
      await win!.webContents.executeJavaScript("document.querySelector('.tabs button[title=\"Earlier conversations\"]').click()");
      await new Promise((r) => setTimeout(r, 500));
      const rows = await win!.webContents.executeJavaScript("document.querySelectorAll('.history-row').length");
      let hist = `${rows} saved`;
      if (rows) {
        await win!.webContents.executeJavaScript("document.querySelector('.history-row').click()");
        await new Promise((r) => setTimeout(r, 500));
        hist += await win!.webContents.executeJavaScript("', opened: ' + document.querySelectorAll('.history-detail .msg').length + ' messages, continue button ' + (document.querySelector('.history-bar .primary') ? 'ok' : 'MISSING')");
      }
      await new Promise((r) => setTimeout(r, settings.panel.autoHideSeconds * 1000 + 2500));
      const autoHide = win!.isVisible() ? "STILL VISIBLE after idle timeout" : `auto-hid after ${settings.panel.autoHideSeconds}s idle ok`;
      console.log(`[render-check] ${collapsed} | ${panel} | finance: ${fin} | history: ${hist} | ${autoHide}`);
      app.quit();
    });
  }

  app.on("will-quit", () => {
    conversations?.flush();
    globalShortcut.unregisterAll();
    voice.dispose();
    media.resumeOnQuit();
    void mcp.close();
  });
}

function logEvent(channel: string, payload: unknown): void {
  const p = payload as Record<string, unknown>;
  if (channel === "chat:delta") process.stdout.write(String(p.delta));
  else if (channel === "chat:item" && p.kind !== "assistant") console.log(`\n[${String(p.kind)}${p.name ? `:${String(p.name)}:${String(p.status)}` : ""}] ${String(p.text ?? p.summary ?? "")}`);
  else if (channel === "jobs:update") return;
  else if (channel === "confirm:request") console.log(`\n[confirm] ${String(p.title)}\n${String(p.details)}`);
}

/** `npm run smoke:connectors`: print connector status and run every safe read tool once. */
async function smoke(tools: ToolRegistry, mcpReady: Promise<void>, status: () => Promise<StatusInfo>): Promise<void> {
  await mcpReady;
  const s = await status();
  console.log("\n== Connectors ==");
  for (const c of s.connectors) console.log(`${c.ok ? "✔" : "✘"} ${c.name}: ${c.detail}`);
  console.log(`wake mode: ${s.wakeMode}, speech-to-text ready: ${s.sttReady}`);
  const ctx = { signal: new AbortController().signal, ui, jobs: new JobManager(ui), confirm: async () => ({ decision: "reject" as const }), speak: () => undefined };
  for (const [name, input] of [["list_repos", {}], ["finance_month_summary", {}], ["dev_jobs", {}], ["gmail_search", { max_results: 3 }], ["calendar_list_calendars", {}], ["calendar_list_events", { from: localDate(), to: localDate(), max_results: 3 }], ["calendar_find_free_time", { from: localDate(), to: localDate(new Date(Date.now() + 7 * 86_400_000)) }]] as const) {
    const t = tools.get(name)!;
    const parsed = t.parse(input);
    try {
      const out = parsed.ok ? await t.run(parsed.data, ctx) : parsed.error;
      console.log(`✔ ${name}: ${String(out).slice(0, 160).replace(/\s+/g, " ")}`);
    } catch (e) {
      console.log(`✘ ${name}: ${(e as Error).message}`);
    }
  }
  const writes = tools.list().filter((t) => t.kind === "write").map((t) => t.name);
  console.log(`\nwrite tools behind the confirm card (${writes.length}): ${writes.join(", ")}`);
  app.quit();
}

app.whenReady().then(main).catch((e) => {
  console.error(e);
  app.quit();
});
app.on("second-instance", () => showPanel());
app.on("window-all-closed", () => {
  /* keep running in the menu bar */
});
