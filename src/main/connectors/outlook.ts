import { z } from "zod";
import { sayRecipients } from "../agent/answer.js";
import { defineTool, type AgentTool } from "../agent/tools.js";
import type { Settings } from "../config.js";
import { run } from "../util.js";
import type { ComputerUse } from "./computerUse.js";

/**
 * Outlook for Mac without Microsoft Graph.
 * Legacy Outlook is scripted with JXA (arguments passed via argv, never interpolated).
 * New Outlook has almost no scripting support, so it falls back to computer use.
 */
export class Outlook {
  constructor(private settings: Settings, private cu: ComputerUse) {}

  async mode(): Promise<"applescript" | "computer-use"> {
    if (this.settings.outlook.mode !== "auto") return this.settings.outlook.mode;
    const r = await run("/usr/bin/defaults", ["read", "com.microsoft.Outlook", "IsRunningNewOutlook"]);
    return r.stdout.trim() === "1" ? "computer-use" : "applescript";
  }

  private async jxa(script: string, ...args: string[]): Promise<string> {
    const r = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, ...args], { timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error(`Outlook scripting failed: ${r.stderr.trim()} (allow Automation access for Outlook in System Settings → Privacy)`);
    return r.stdout.trim();
  }

  tools(): AgentTool[] {
    const composeSchema = z.object({
      to: z.string(),
      cc: z.string().optional(),
      subject: z.string(),
      body: z.string(),
      reply_to_subject: z.string().optional().describe("When replying: the subject of the message being replied to"),
    });
    return [
      defineTool({
        name: "outlook_unread",
        description: "List unread emails in the Outlook inbox (sender, subject, time, preview).",
        kind: "read",
        schema: z.object({ max_results: z.number().int().min(1).max(50).default(20) }),
        describe: () => "Outlook unread",
        run: async (i, ctx) => {
          if ((await this.mode()) === "computer-use") {
            return this.cu.runTask(
              `Look at the Inbox in Microsoft Outlook. List up to ${i.max_results} unread emails (sender, subject, received time, and a one-line preview from the message list). Do not open, move, flag, delete, or reply to any message.`,
              ctx,
              { approvalKey: "outlook-read", title: "Read Outlook inbox with screen control", app: "Microsoft Outlook" },
            );
          }
          return this.jxa(
            `function run(argv){ const o = Application('Microsoft Outlook'); const max = Number(argv[0]);
              const msgs = o.inbox.messages.whose({isRead: false})(); const out = [];
              for (let k = 0; k < msgs.length && out.length < max; k++) { const m = msgs[k];
                let s = {}; try { s = m.sender(); } catch(e) {}
                let txt = ''; try { txt = (m.plainTextContent() || '').replace(/\\s+/g,' ').slice(0, 300); } catch(e) {}
                out.push({ id: m.id(), from: (s.name||'') + ' <' + (s.address||'') + '>', subject: m.subject(), received: String(m.timeReceived()), preview: txt }); }
              return JSON.stringify(out); }`,
            String(i.max_results),
          );
        },
      }),
      defineTool({
        name: "outlook_read",
        description: "Read one Outlook email in full (legacy Outlook: by id from outlook_unread; New Outlook: by subject).",
        kind: "read",
        schema: z.object({ id: z.string().optional(), subject: z.string().optional() }),
        describe: (i) => `Outlook read ${i.id ?? i.subject}`,
        run: async (i, ctx) => {
          if ((await this.mode()) === "computer-use") {
            return this.cu.runTask(`In Microsoft Outlook, open the email with subject "${i.subject ?? i.id}" in the Inbox and report its sender, recipients, date and full text. Do not reply, move or delete anything.`, ctx, {
              approvalKey: "outlook-read",
              title: "Read an Outlook email with screen control",
              app: "Microsoft Outlook",
            });
          }
          if (!i.id) throw new Error("id is required for legacy Outlook");
          return this.jxa(
            `function run(argv){ const o = Application('Microsoft Outlook'); const m = o.messages.byId(Number(argv[0]));
              let s = {}; try { s = m.sender(); } catch(e) {}
              return JSON.stringify({ from: (s.name||'')+' <'+(s.address||'')+'>', subject: m.subject(), received: String(m.timeReceived()), body: (m.plainTextContent()||'').slice(0, 15000) }); }`,
            i.id,
          );
        },
      }),
      defineTool({
        name: "outlook_send",
        description: "Send an email from Outlook.",
        kind: "write",
        schema: composeSchema,
        describe: (i) => ({
          card: `Send email from Outlook (uses screen control with New Outlook)\nTo: ${i.to}${i.cc ? `\nCc: ${i.cc}` : ""}\nSubject: ${i.subject}\n\n${i.body}`,
          spoken: `Email ${sayRecipients(i.to, i.cc)} from Outlook about ${i.subject}`,
        }),
        run: async (i, ctx) => {
          if ((await this.mode()) === "computer-use") {
            const how = i.reply_to_subject ? `Open the email with subject "${i.reply_to_subject}" and click Reply.` : "Click New Mail.";
            return this.cu.runTask(
              `In Microsoft Outlook: ${how} Set To to "${i.to}"${i.cc ? `, Cc to "${i.cc}"` : ""}, Subject to "${i.subject}", and the body to exactly:\n---\n${i.body}\n---\nThen send it. Report when sent.`,
              ctx,
              { preApproved: true, app: "Microsoft Outlook" },
            );
          }
          return this.jxa(
            `function run(argv){ const o = Application('Microsoft Outlook');
              const m = o.OutgoingMessage({ subject: argv[1], plainTextContent: argv[3] }); o.outgoingMessages.push(m);
              argv[0].split(/[;,]/).map(x=>x.trim()).filter(Boolean).forEach(a => m.toRecipients.push(o.ToRecipient({ emailAddress: { address: a } })));
              (argv[2]||'').split(/[;,]/).map(x=>x.trim()).filter(Boolean).forEach(a => m.ccRecipients.push(o.CcRecipient({ emailAddress: { address: a } })));
              m.send(); return 'Sent.'; }`,
            i.to,
            i.subject,
            i.cc ?? "",
            i.body,
          );
        },
      }),
    ];
  }
}
