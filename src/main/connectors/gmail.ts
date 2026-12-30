import { google, type gmail_v1 } from "googleapis";
import { z } from "zod";
import { sayRecipients } from "../agent/answer.js";
import { defineTool, type AgentTool } from "../agent/tools.js";
import type { GoogleAuth } from "./google.js";

/** Gmail via the official API, using the shared Google sign-in. */
export class Gmail {
  constructor(private google: GoogleAuth) {}

  private call<T>(fn: (gm: gmail_v1.Gmail) => Promise<T>): Promise<T> {
    return this.google.call("gmail", (auth) => fn(google.gmail({ version: "v1", auth })));
  }

  async search(query: string, max: number) {
    return this.call(async (gm) => {
      const list = await gm.users.messages.list({ userId: "me", q: query, maxResults: max });
      const ids = (list.data.messages ?? []).map((m) => m.id!);
      return Promise.all(
        ids.map(async (id) => {
          const m = await gm.users.messages.get({ userId: "me", id, format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date"] });
          const h = header(m.data);
          return { id, threadId: m.data.threadId, from: h("From"), subject: h("Subject"), date: h("Date"), snippet: m.data.snippet, labels: m.data.labelIds };
        }),
      );
    });
  }

  async read(id: string) {
    const m = await this.call((gm) => gm.users.messages.get({ userId: "me", id, format: "full" }));
    const h = header(m.data);
    return { id, threadId: m.data.threadId, from: h("From"), to: h("To"), cc: h("Cc"), subject: h("Subject"), date: h("Date"), messageId: h("Message-ID"), body: bodyText(m.data.payload).slice(0, 15000) };
  }

  async compose(o: { to: string; cc?: string; subject: string; body: string; replyToId?: string }, send: boolean) {
    let threadId: string | undefined;
    const headers = [`To: ${o.to}`, ...(o.cc ? [`Cc: ${o.cc}`] : []), `Subject: ${encodeHeader(o.subject)}`, "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: 8bit"];
    if (o.replyToId) {
      const orig = await this.read(o.replyToId);
      threadId = orig.threadId ?? undefined;
      if (orig.messageId) headers.push(`In-Reply-To: ${orig.messageId}`, `References: ${orig.messageId}`);
    }
    const raw = Buffer.from(`${headers.join("\r\n")}\r\n\r\n${o.body}`).toString("base64url");
    if (send) {
      const r = await this.call((gm) => gm.users.messages.send({ userId: "me", requestBody: { raw, threadId } }));
      return `Sent (id ${r.data.id}).`;
    }
    const r = await this.call((gm) => gm.users.drafts.create({ userId: "me", requestBody: { message: { raw, threadId } } }));
    return `Draft saved (draft id ${r.data.id}).`;
  }

  async modify(ids: string[], add: string[], remove: string[]) {
    await this.call((gm) => gm.users.messages.batchModify({ userId: "me", requestBody: { ids, addLabelIds: add, removeLabelIds: remove } }));
    return `Updated ${ids.length} message(s).`;
  }

  tools(): AgentTool[] {
    const composeSchema = z.object({
      to: z.string(),
      cc: z.string().optional(),
      subject: z.string(),
      body: z.string().describe("Plain-text body"),
      reply_to_message_id: z.string().optional().describe("Gmail message id when replying (keeps the thread)"),
    });
    const show = (i: z.infer<typeof composeSchema>) => `To: ${i.to}${i.cc ? `\nCc: ${i.cc}` : ""}\nSubject: ${i.subject}\n\n${i.body}`;
    return [
      defineTool({
        name: "gmail_search",
        description: "Search Gmail with Gmail query syntax and list matching messages (id, from, subject, date, snippet). Default: unread in inbox.",
        kind: "read",
        schema: z.object({ query: z.string().default("is:unread in:inbox"), max_results: z.number().int().min(1).max(50).default(20) }),
        describe: (i) => `Gmail: ${i.query}`,
        run: async (i) => JSON.stringify(await this.search(i.query, i.max_results), null, 1),
      }),
      defineTool({
        name: "gmail_read",
        description: "Read the full text of one Gmail message.",
        kind: "read",
        schema: z.object({ id: z.string() }),
        describe: (i) => `Gmail read ${i.id}`,
        run: async (i) => JSON.stringify(await this.read(i.id), null, 1),
      }),
      defineTool({
        name: "gmail_create_draft",
        description: "Save a Gmail draft (optionally as a reply in the same thread).",
        kind: "write",
        schema: composeSchema,
        describe: (i) => `Save Gmail draft\n${show(i)}`,
        run: async (i) => this.compose({ to: i.to, cc: i.cc, subject: i.subject, body: i.body, replyToId: i.reply_to_message_id }, false),
      }),
      defineTool({
        name: "gmail_send",
        description: "Send an email from Gmail (optionally as a reply in the same thread).",
        kind: "write",
        schema: composeSchema,
        describe: (i) => ({ card: `Send email from Gmail\n${show(i)}`, spoken: `Email ${sayRecipients(i.to, i.cc)} about ${i.subject}` }),
        run: async (i) => this.compose({ to: i.to, cc: i.cc, subject: i.subject, body: i.body, replyToId: i.reply_to_message_id }, true),
      }),
      defineTool({
        name: "gmail_update_labels",
        description: "Archive (remove INBOX), mark read (remove UNREAD), mark unread (add UNREAD), star (add STARRED) Gmail messages.",
        kind: "write",
        schema: z.object({ ids: z.array(z.string()).min(1), add_labels: z.array(z.string()).default([]), remove_labels: z.array(z.string()).default([]) }),
        describe: (i) => `Gmail: ${i.ids.length} message(s)${i.add_labels.length ? ` +${i.add_labels.join(",")}` : ""}${i.remove_labels.length ? ` −${i.remove_labels.join(",")}` : ""}`,
        run: async (i) => this.modify(i.ids, i.add_labels, i.remove_labels),
      }),
    ];
  }
}

function header(m: gmail_v1.Schema$Message) {
  const hs = m.payload?.headers ?? [];
  return (name: string) => hs.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function bodyText(part: gmail_v1.Schema$MessagePart | undefined): string {
  if (!part) return "";
  const decode = (d?: string | null) => (d ? Buffer.from(d, "base64url").toString("utf8") : "");
  if (part.mimeType === "text/plain" && part.body?.data) return decode(part.body.data);
  const parts = part.parts ?? [];
  const plain = parts.map(bodyText).find((t) => t.trim());
  if (plain) return plain;
  if (part.mimeType === "text/html" && part.body?.data) return htmlToText(decode(part.body.data));
  return "";
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function encodeHeader(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
}
