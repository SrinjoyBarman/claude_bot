import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { shell } from "electron";
import { google } from "googleapis";
import { CONFIG_DIR } from "../config.js";
import { getSecret, setSecret } from "../secrets.js";
import { googleErrorMessage, hasService, isExpired, RECONNECT, SCOPES, SERVICE_NAME, type GoogleService } from "./googleScopes.js";

const CLIENT_FILE = path.join(CONFIG_DIR, "google-oauth.json");
const TOKEN = "GMAIL_TOKEN"; // name kept from the Gmail-only version so existing sign-ins still work

export type OAuth2 = InstanceType<typeof google.auth.OAuth2>;

function loadClientCreds(): { client_id: string; client_secret: string } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(CLIENT_FILE, "utf8")) as { installed?: { client_id: string; client_secret: string } };
    return raw.installed ?? null;
  } catch {
    return null;
  }
}

/** One Google sign-in shared by Gmail, Calendar and Contacts (OAuth "desktop app" client, loopback redirect). */
export class GoogleAuth {
  private auth: OAuth2 | null = null;
  private expired = false;

  private scope(): string | undefined {
    return (JSON.parse(getSecret(TOKEN) ?? "{}") as { scope?: string }).scope;
  }

  status(service: GoogleService): { ok: boolean; detail: string } {
    if (!loadClientCreds()) return { ok: false, detail: `put your Google OAuth desktop client JSON at ${CLIENT_FILE}` };
    if (!getSecret(TOKEN)) return { ok: false, detail: "not connected — menu bar ✦ → Connect Google…" };
    if (this.expired) return { ok: false, detail: "sign-in expired — menu bar ✦ → Connect Google…" };
    if (!hasService(this.scope(), service)) return { ok: false, detail: "permission not granted — menu bar ✦ → Connect Google… and tick every box" };
    return { ok: true, detail: "connected" };
  }

  private client(redirectUri?: string): OAuth2 {
    const creds = loadClientCreds();
    if (!creds) throw new Error(`Google is not set up: save the OAuth desktop client JSON to ${CLIENT_FILE}`);
    return new google.auth.OAuth2(creds.client_id, creds.client_secret, redirectUri);
  }

  /** Interactive sign-in: opens the browser, receives the code on a loopback port. Returns a message for the user. */
  async connect(): Promise<string> {
    this.client(); // fail before opening anything if the JSON is missing
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const oauth = this.client(redirect);
    const state = crypto.randomBytes(16).toString("hex");
    const url = oauth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: SCOPES, state });
    let timer: NodeJS.Timeout | undefined;
    const code = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Google sign-in timed out")), 300_000);
      server.on("request", (req, res) => {
        const q = new URL(req.url ?? "/", redirect).searchParams;
        const c = q.get("code");
        // Ignore anything that is not the answer to this sign-in (favicon requests, other pages).
        if (q.get("state") !== state || !(c || q.get("error"))) {
          res.writeHead(404, { Connection: "close" }).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html", Connection: "close" });
        res.end(c ? "<h3>Signed in to Google. You can close this tab.</h3>" : "<h3>Sign-in failed.</h3>");
        if (c) resolve(c);
        else reject(new Error(`Google sign-in failed: ${q.get("error")}`));
      });
      shell.openExternal(url).catch(reject);
    }).finally(() => {
      clearTimeout(timer);
      server.close();
    });
    const { tokens } = await oauth.getToken(code);
    setSecret(TOKEN, JSON.stringify(tokens));
    this.auth = null;
    this.expired = false;
    const missing = (Object.keys(SERVICE_NAME) as GoogleService[]).filter((s) => !hasService(tokens.scope, s)).map((s) => SERVICE_NAME[s]);
    return missing.length ? `Google connected, but without permission for ${missing.join(" and ")}. Connect again and tick every box to use it.` : "Google connected: Gmail, Calendar and Contacts are ready.";
  }

  private authClient(): OAuth2 {
    if (!this.auth) {
      const oauth = this.client();
      oauth.setCredentials(JSON.parse(getSecret(TOKEN)!));
      oauth.on("tokens", (t) => {
        // A refresh by a client from before a reconnect must not overwrite the new sign-in.
        if (this.auth === oauth) setSecret(TOKEN, JSON.stringify({ ...JSON.parse(getSecret(TOKEN) ?? "{}"), ...t }));
      });
      this.auth = oauth;
    }
    return this.auth;
  }

  /** Throw, with what to do about it, unless the user is signed in and granted this service. */
  require(service: GoogleService): void {
    if (!getSecret(TOKEN)) throw new Error(`Google is not connected. Ask the user to ${RECONNECT}.`);
    if (!hasService(this.scope(), service)) throw new Error(`${SERVICE_NAME[service]} permission has not been granted yet. Ask the user to ${RECONNECT}.`);
  }

  /** Run API calls for one service, with clear errors for missing permission, disabled API or expired sign-in. */
  async call<T>(service: GoogleService, fn: (auth: OAuth2) => Promise<T>): Promise<T> {
    this.require(service);
    const auth = this.authClient();
    try {
      return await fn(auth);
    } catch (e) {
      if (isExpired(e)) this.expired = true;
      throw new Error(googleErrorMessage(e, service), { cause: e });
    }
  }
}
