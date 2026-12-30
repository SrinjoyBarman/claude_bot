import { useEffect, useState } from "react";
import type { SecretField, StatusInfo } from "../../shared/types";

/** An error from the main process, without Electron's prefix. */
const plainError = (e: Error) => e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const TEACH_SECONDS = 35;
const SENTENCES = [
  "Hey Claude, what's on my calendar today?",
  "Hey Claude, check my email and tell me what's important.",
  "Yes, go ahead. No, cancel that. Approve it.",
  "Hey Claude, find a free hour on Thursday afternoon and invite the team.",
  "Add two thousand rupees for groceries, and remind me to call the bank tomorrow morning.",
  "The quick brown fox jumps over the lazy dog while the sun sets behind the hills.",
];

function YourVoice({ status }: { status: StatusInfo | null }) {
  const [left, setLeft] = useState(0);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!recording) return;
    setLeft(TEACH_SECONDS);
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [recording]);
  // Leaving this screen stops the recording.
  useEffect(() => () => void window.bot.cancelTeaching(), []);

  const teach = async () => {
    setMsg("");
    setRecording(true);
    try {
      setMsg(await window.bot.teachVoice());
    } catch (e) {
      setMsg(plainError(e as Error));
    }
    setRecording(false);
  };
  const v = status?.voice;
  return (
    <>
      <h4>Your voice</h4>
      <div className="conn">
        <span className={v?.taught ? "ok" : "bad"}>{v?.taught ? "●" : "○"}</span> <span className="muted">{v?.detail}</span>
      </div>
      {recording ? (
        <>
          <div className="note">
            <strong>{left ? `Read these aloud, and start again if you finish: ${left}s` : "Learning your voice…"}</strong>
            {SENTENCES.map((s) => <p key={s}>{s}</p>)}
          </div>
          <button className="btn" onClick={() => void window.bot.cancelTeaching()}>Cancel</button>
        </>
      ) : (
        <>
          <div className="muted small">Ignores songs, videos and other people. Turn off any music, then read a few sentences for {TEACH_SECONDS} seconds. The recording isn't kept.</div>
          <div className="row">
            <button className="btn" disabled={!v?.available} onClick={() => void teach()}>{v?.taught ? "Teach again" : "Teach my voice"}</button>
            {v?.taught && <button className="btn" onClick={() => void window.bot.removeVoice().then(() => setMsg("Removed. Listening to everyone."))}>Remove</button>}
          </div>
        </>
      )}
      {msg && <div className="note">{msg}</div>}
    </>
  );
}

function Screenshots({ until }: { until: number | null }) {
  const [msg, setMsg] = useState("");
  const set = (on: boolean) => {
    setMsg("");
    void window.bot.allowScreenshots(on).catch((e: Error) => setMsg(plainError(e)));
  };
  const time = until && new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return (
    <>
      <h4>Screenshots</h4>
      <div className="muted small">
        {time
          ? `This panel shows in screenshots and screen sharing until ${time}. Press ⌘⇧4, then Space, and click the panel.`
          : "This panel is hidden from screenshots and screen sharing. You can show it for 5 minutes."}
      </div>
      <button className="btn" onClick={() => set(!until)}>{until ? "Hide from screenshots" : "Allow screenshots"}</button>
      {msg && <div className="note">{msg}</div>}
    </>
  );
}

export function Settings({ status, screenshotsUntil }: { status: StatusInfo | null; screenshotsUntil: number | null }) {
  const [fields, setFields] = useState<SecretField[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const load = () => void window.bot.getSettings().then(setFields);
  useEffect(load, []);

  const save = async (key: string) => {
    await window.bot.setSecret(key, values[key] ?? "");
    setValues((v) => ({ ...v, [key]: "" }));
    setMsg("Saved. Restart the app for voice / Jira / Azure DevOps changes to take effect.");
    load();
  };

  return (
    <div className="settings">
      <h4>Connections</h4>
      {status?.connectors.map((c) => (
        <div key={c.name} className="conn">
          <span className={c.ok ? "ok" : "bad"}>{c.ok ? "●" : "○"}</span> <strong>{c.name}</strong> <span className="muted">{c.detail}</span>
        </div>
      ))}
      <button className="btn" onClick={() => window.bot.connectGoogle().then(setMsg, (e: Error) => setMsg(e.message))}>Connect Google…</button>

      <YourVoice status={status} />

      <Screenshots until={screenshotsUntil} />

      <h4>Keys & accounts</h4>
      <div className="muted small">Stored encrypted with the macOS Keychain. Values are never shown again.</div>
      {fields.map((f) => (
        <div key={f.key} className="field">
          <label>
            {f.label} {f.set ? <span className="ok small">✓ set</span> : null}
          </label>
          {f.help && <div className="muted small">{f.help}</div>}
          <div className="row">
            <input className="input" type={/KEY|TOKEN|PAT/.test(f.key) ? "password" : "text"} placeholder={f.set ? "•••••• (enter to replace)" : ""} value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
            <button className="btn" onClick={() => save(f.key)}>{values[f.key] ? "Save" : f.set ? "Clear" : "Save"}</button>
          </div>
        </div>
      ))}
      {msg && <div className="note">{msg}</div>}
      <div className="muted small">More options (voice, hotkey, model, budgets): ~/.claude_bot/settings.json · repos: repos.yaml · Jira/ADO servers: mcp.json</div>
    </div>
  );
}
