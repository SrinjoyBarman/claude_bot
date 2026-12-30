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
let server;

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
        folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
        chat: cmds.includes("workbench.action.chat.open"),
        copilot: Boolean(vscode.extensions.getExtension("GitHub.copilot-chat")),
      };
    }
    case "/chat": {
      // Opens the Chat view in agent mode with the prompt and submits it.
      await vscode.commands.executeCommand("workbench.action.chat.open", { query: String(payload.query || ""), mode: payload.mode || "agent", isPartialQuery: Boolean(payload.draft) });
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
