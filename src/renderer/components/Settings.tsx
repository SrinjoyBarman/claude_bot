import { useEffect, useState } from "react";
import type { SecretField, StatusInfo } from "../../shared/types";

export function Settings({ status }: { status: StatusInfo | null }) {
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
