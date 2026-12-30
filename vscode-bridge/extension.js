// Claude Bot Bridge — a tiny local HTTP server inside each VS Code window.
// Each window registers itself in ~/.claude_bot/bridge/<pid>.json with its port, a random token
// and its workspace folders, so the assistant can find the window that has a given repo open.
const vscode = require("vscode");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = path.join(process.env.CLAUDE_BOT_HOME || path.join(os.homedir(), ".claude_bot"), "bridge");
const FILE = path.join(DIR, `${process.pid}.json`);
const VERSION = require("./package.json").version;
let server;

/** Copilot runs, by id: { status: "running" | "finished" | "waiting" | "error", detail } */
const runs = new Map();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const openChat = (options) => vscode.commands.executeCommand("workbench.action.chat.open", { mode: "agent", ...options });

/**
 * Starts the prompt in a new Copilot "Local" chat whose permissions are set to "Allow all". `/autoApprove` is VS
 * Code's own chat command: it changes that one chat, not the user's settings or their other chats.
 * `models`: Copilot model ids in order of preference; the first one the user's plan offers is used.
 * `restoreModel`: the user's own choice. VS Code remembers the model we pick for their next chat, so it is put back.
 */
async function startRun(query, { models, restoreModel, allowAll }) {
  const offered = models.length ? await vscode.lm.selectChatModels({ vendor: "copilot" }) : [];
  const model = models.map((id) => offered.find((m) => m.id === id)).find(Boolean);
  await vscode.commands.executeCommand("workbench.action.chat.newLocalChat");
  await pause(700);
  if (allowAll) {
    await openChat({ query: "/autoApprove" });
    await pause(1500); // the command runs after openChat returns
  }
  const id = crypto.randomUUID();
  const run = { status: "running", detail: "" };
  runs.set(id, run);
  const set = (status, detail) => run.status === "running" && Object.assign(run, { status, detail: String(detail || "") });
  // blockOnResponse: resolves when Copilot has finished, or is stuck waiting for the user.
  openChat({ query, blockOnResponse: true, ...(model ? { modelSelector: { vendor: "copilot", id: model.id } } : {}) }).then(
    (res) => {
      if (res && res.type === "confirmation") set("waiting", res.title || res.toolId || res.kind);
      else if (res && res.errorDetails) set("error", res.errorDetails.message || "Copilot stopped with an error");
      else if (!res) set("error", "Copilot did not accept the prompt");
      else set("finished");
    },
    (e) => set("error", (e && e.message) || e),
  );
  if (model && restoreModel && restoreModel !== model.id) {
    await pause(2500); // the prompt has been sent with the chosen model by now
    await openChat({ modelSelector: { vendor: "copilot", id: restoreModel } }).then(undefined, () => {});
  }
  return { id, model: model ? model.name : null };
}

function register(port, token) {
  fs.mkdirSync(DIR, { recursive: true });
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  fs.writeFileSync(FILE, JSON.stringify({ pid: process.pid, port, token, folders, updatedAt: Date.now() }), { mode: 0o600 });
}

function body(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 1e6) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function handle(route, payload) {
  switch (route) {
    case "/health": {
      const cmds = await vscode.commands.getCommands(true);
      return {
        version: VERSION,
        folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
        chat: cmds.includes("workbench.action.chat.open"),
        copilot: Boolean(vscode.extensions.getExtension("GitHub.copilot-chat")),
      };
    }
    case "/chat": {
      if (payload.track) return startRun(String(payload.query || ""), { models: (payload.models || []).map(String), restoreModel: payload.restoreModel, allowAll: Boolean(payload.allowAll) });
      // Opens the Chat view in agent mode with the prompt and submits it.
      await vscode.commands.executeCommand("workbench.action.chat.open", { query: String(payload.query || ""), mode: payload.mode || "agent", isPartialQuery: Boolean(payload.draft) });
      return { ok: true };
    }
    case "/chat/status": {
      const run = runs.get(String(payload.id));
      if (!run) throw Object.assign(new Error("VS Code was reloaded, so this Copilot run is no longer tracked"), { status: 404 });
      return run;
    }
    case "/models":
      return { models: (await vscode.lm.selectChatModels({ vendor: "copilot" })).map((m) => ({ id: m.id, name: m.name, family: m.family })) };
    case "/chat/cancel": {
      await vscode.commands.executeCommand("workbench.action.chat.cancel");
      return { ok: true };
    }
    case "/open": {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(String(payload.path)));
      await vscode.window.showTextDocument(doc, { preview: false });
      return { ok: true };
    }
    case "/scm": {
      await vscode.commands.executeCommand("workbench.view.scm");
      return { ok: true };
    }
    default:
      throw Object.assign(new Error("not found"), { status: 404 });
  }
}

function activate(context) {
  const token = crypto.randomBytes(24).toString("hex");
  server = http.createServer(async (req, res) => {
    if (req.headers["x-bridge-token"] !== token || req.method !== "POST") {
      res.writeHead(403).end();
      return;
    }
    try {
      const out = await handle(req.url, await body(req));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(e.status || 500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(e.message || e) }));
    }
  });
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    register(port, token);
    context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => register(port, token)));
  });
}

function deactivate() {
  try {
    fs.rmSync(FILE, { force: true });
  } catch {}
  server && server.close();
}

module.exports = { activate, deactivate };
