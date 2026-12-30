import { google, type people_v1 } from "googleapis";
import { z } from "zod";
import { defineTool, type AgentTool } from "../agent/tools.js";
import { dedupe, matches, parseAddresses } from "./contactMatch.js";
import type { GoogleAuth } from "./google.js";

const FIELDS = "names,emailAddresses";
type Found = { name: string; email: string; source: string };

/** Finds a person's email address in Google Contacts, "other contacts" and past Gmail messages. */
export class Contacts {
  private warm: Promise<unknown> | null = null;

  constructor(private google: GoogleAuth) {}

  private people(query: string): Promise<Found[]> {
    return this.google.call("contacts", async (auth) => {
      const api = google.people({ version: "v1", auth });
      // Google asks for an empty search first, to load its search cache.
      this.warm ??= Promise.all([api.people.searchContacts({ query: "", readMask: FIELDS }), api.otherContacts.search({ query: "", readMask: FIELDS })]);
      try {
        await this.warm;
      } catch (e) {
        this.warm = null;
        throw e;
      }
      const [mine, other] = await Promise.all([
        api.people.searchContacts({ query, readMask: FIELDS, pageSize: 15 }),
        api.otherContacts.search({ query, readMask: FIELDS, pageSize: 15 }),
      ]);
      const rows = (r: people_v1.Schema$SearchResult[] | undefined, source: string) =>
        (r ?? []).flatMap(({ person }) => (person?.emailAddresses ?? []).flatMap((e) => (e.value ? [{ name: person?.names?.[0]?.displayName ?? "", email: e.value, source }] : [])));
      return [...rows(mine.data.results, "contacts"), ...rows(other.data.results, "people you've emailed")];
    });
  }

  private pastEmail(query: string): Promise<Found[]> {
    return this.google.call("gmail", async (auth) => {
      const words = query.replace(/[^\p{L}\p{M}\p{N}@.\s_-]/gu, " ").trim();
      if (!words) return [];
      const gm = google.gmail({ version: "v1", auth });
      const list = await gm.users.messages.list({ userId: "me", q: `from:(${words}) OR to:(${words}) OR cc:(${words})`, maxResults: 25 });
      const msgs = await Promise.all((list.data.messages ?? []).map((m) => gm.users.messages.get({ userId: "me", id: m.id!, format: "metadata", metadataHeaders: ["From", "To", "Cc"] })));
      return msgs
        .flatMap((m) => m.data.payload?.headers ?? [])
        .flatMap((h) => parseAddresses(h.value ?? ""))
        .filter((a) => matches(words, a))
        .map((a) => ({ ...a, source: "past email" }));
    });
  }

  async find(query: string) {
    const results = await Promise.allSettled([this.people(query), this.pastEmail(query)]);
    const errors = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as Error).message] : []));
    if (errors.length === results.length) throw new Error(errors.join(" "));
    const found = dedupe(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
    return { matches: found.slice(0, 20), ...(errors.length ? { not_searched: errors } : {}) };
  }

  tools(): AgentTool[] {
    return [
      defineTool({
        name: "contacts_find_address",
        description: "Find a person's email address by name (or part of an address) in Google Contacts and past Gmail messages. Speech recognition can misspell names, so try another spelling if nothing matches. If several people match, ask the user which one.",
        kind: "read",
        schema: z.object({ query: z.string().trim().min(2) }),
        describe: (i) => `Contacts: ${i.query}`,
        run: async (i) => JSON.stringify(await this.find(i.query), null, 1),
      }),
    ];
  }
}
