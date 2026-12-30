import { google, type calendar_v3 } from "googleapis";
import { z } from "zod";
import { sayPeople } from "../agent/answer.js";
import { defineTool, type AgentTool, type Description } from "../agent/tools.js";
import { newId } from "../util.js";
import { buildEvent, freeSlots, guestList, instantOf, macZone, meetRequest, mergeGuests, people, reschedule, rescheduleSeries, spokenWhen, TIME_RE, toInstant, whenText, type NewEvent, type Span } from "./calendarEvent.js";
import type { GoogleAuth } from "./google.js";

type Api = calendar_v3.Calendar;
type Event = calendar_v3.Schema$Event;

const TIME = z.string().regex(TIME_RE, "use YYYY-MM-DDTHH:MM, or YYYY-MM-DD for all-day");
const EMAILS = z.array(z.email()).max(100).default([]);
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const ZONE = z.string().optional().describe("IANA zone the times are in, e.g. Asia/Kolkata. Default: the Mac's zone");
const CAL = z.string().default("primary").describe("Calendar id from calendar_list_calendars. Default: the user's main calendar");
const SCOPE = z.enum(["this", "series"]).default("this").describe('For recurring events: "this" occurrence or the whole "series"');
const RRULE = z.string().regex(/^RRULE:FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/).describe('e.g. "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10"');

const createSchema = z.object({
  title: z.string().min(1),
  start: TIME.describe("Local wall time YYYY-MM-DDTHH:MM, or YYYY-MM-DD for an all-day event"),
  end: TIME.optional().describe("Same form as start. For all-day events, the last day (inclusive)"),
  duration_minutes: z.number().int().min(5).max(1440).optional().describe("Used when end is omitted. Default 30"),
  time_zone: ZONE,
  guests: EMAILS.describe("Email addresses to invite. Never guess one: use contacts_find_address or ask"),
  optional_guests: EMAILS,
  location: z.string().optional(),
  description: z.string().optional().describe("Agenda or message; guests see it in the invite"),
  meet: z.boolean().optional().describe("Google Meet link. Default: yes when there are guests. Set false for in-person meetings or if the user doesn't want one"),
  reminder_minutes: z.array(z.number().int().min(0).max(40320)).max(5).optional().describe("Popup reminders for the user, in minutes before the start"),
  recurrence: RRULE.optional(),
  calendar_id: CAL,
});

const updateSchema = z.object({
  event_id: z.string(),
  calendar_id: CAL,
  scope: SCOPE,
  title: z.string().min(1).optional(),
  start: TIME.optional().describe("New start. The length is kept unless end or duration_minutes is given"),
  end: TIME.optional(),
  duration_minutes: z.number().int().min(5).max(1440).optional(),
  time_zone: ZONE,
  add_guests: EMAILS,
  add_optional_guests: EMAILS,
  remove_guests: EMAILS,
  location: z.string().optional().describe("Empty string clears it"),
  description: z.string().optional().describe("Replaces the whole description"),
  add_meet: z.boolean().default(false),
});

const refSchema = z.object({ event_id: z.string(), calendar_id: CAL, scope: SCOPE });
const respondSchema = refSchema.extend({ response: z.enum(["accepted", "declined", "tentative"]), note: z.string().optional() });

/** Google Calendar: agenda, free time, and meetings whose invites Google emails to the guests. */
export class Calendar {
  constructor(private google: GoogleAuth) {}

  private call<T>(fn: (api: Api) => Promise<T>): Promise<T> {
    return this.google.call("calendar", (auth) => fn(google.calendar({ version: "v3", auth })));
  }

  async list(i: { from: string; to: string; query?: string; calendar_id: string; max_results: number }) {
    const tz = macZone();
    const from = toInstant(i.from, tz);
    const to = i.to.length === 10 ? toInstant(`${i.to}T23:59:59`, tz) : toInstant(i.to, tz);
    if (to <= from) throw new Error("`to` must be after `from`.");
    const r = await this.call((api) =>
      api.events.list({ calendarId: i.calendar_id, timeMin: from.toISOString(), timeMax: to.toISOString(), q: i.query, singleEvents: true, orderBy: "startTime", maxResults: i.max_results }),
    );
    return { events: (r.data.items ?? []).map(view), ...(r.data.nextPageToken ? { more: "There are more events; narrow the range." } : {}) };
  }

  private async get(calendarId: string, eventId: string): Promise<Event> {
    return (await this.call((api) => api.events.get({ calendarId, eventId }))).data;
  }

  /** The picked occurrence, and the event to change: itself, or the series it belongs to. */
  private async target(i: z.infer<typeof refSchema>): Promise<{ picked: Event; ev: Event; series: boolean }> {
    const picked = await this.get(i.calendar_id, i.event_id);
    if (picked.status === "cancelled") throw new Error("That event is already cancelled.");
    const series = i.scope === "series";
    if (series && picked.recurringEventId) return { picked, ev: await this.get(i.calendar_id, picked.recurringEventId), series };
    // The id of a series itself would change every occurrence, so never treat it as a single one.
    if (picked.recurrence && !series) throw new Error('This id is the whole series. Use the id of one occurrence from calendar_list_events, or scope "series".');
    return { picked, ev: picked, series: Boolean(picked.recurrence) };
  }

  private async busy(emails: string[], range: Span): Promise<{ busy: Map<string, Span[]>; hidden: string[] }> {
    const r = await this.call((api) =>
      api.freebusy.query({ requestBody: { timeMin: range.start.toISOString(), timeMax: range.end.toISOString(), items: ["primary", ...emails].map((id) => ({ id })) } }),
    );
    const busy = new Map<string, Span[]>();
    const hidden: string[] = [];
    const byId = new Map(Object.entries(r.data.calendars ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    for (const id of ["primary", ...emails]) {
      const c = byId.get(id.toLowerCase());
      if (!c || c.errors?.length) hidden.push(id);
      else busy.set(id, (c.busy ?? []).map((b) => ({ start: new Date(b.start!), end: new Date(b.end!) })));
    }
    if (hidden.includes("primary")) throw new Error("Could not read the user's own free/busy times.");
    return { busy, hidden };
  }

  async freeTime(i: { from: string; to: string; duration_minutes: number; guests: string[]; day_start: string; day_end: string; include_weekends: boolean }) {
    const tz = macZone();
    const start = new Date(Math.max(toInstant(i.from, tz).getTime(), Date.now()));
    const end = i.to.length === 10 ? toInstant(`${i.to}T23:59:59`, tz) : toInstant(i.to, tz);
    if (end <= start) throw new Error("That range is in the past or ends before it starts.");
    if (end.getTime() - start.getTime() > 32 * 86_400_000) throw new Error("Search at most a month at a time.");
    const { busy, hidden } = await this.busy(i.guests, { start, end });
    const slots = freeSlots([...busy.values()].flat(), { start, end }, { minutes: i.duration_minutes, dayStart: i.day_start, dayEnd: i.day_end, weekends: i.include_weekends, tz });
    return {
      free: slots.slice(0, 25).map((s) => whenText({ dateTime: s.start.toISOString() }, { dateTime: s.end.toISOString() }, tz)),
      ...(hidden.length ? { calendars_not_visible: hidden, note: "Availability of these people is unknown; say so." } : {}),
    };
  }

  /** Clashes at this time, for the approval card. A failed check is reported on the card, never hidden. */
  private async conflicts(ev: Event, guests: string[], ignoreId?: string): Promise<string[]> {
    const range = { start: instantOf(ev.start), end: instantOf(ev.end) };
    try {
      const [mine, others] = await Promise.all([
        this.call((api) => api.events.list({ calendarId: "primary", timeMin: range.start.toISOString(), timeMax: range.end.toISOString(), singleEvents: true, maxResults: 20 })),
        guests.length ? this.busy(guests.slice(0, 40), range) : null,
      ]);
      const own = (mine.data.items ?? []).filter(
        (e) => e.id !== ignoreId && e.recurringEventId !== ignoreId && e.transparency !== "transparent" && !e.attendees?.some((a) => a.self && a.responseStatus === "declined"),
      );
      const out = own.map((e) => `⚠ You already have: ${e.summary ?? "(busy)"} — ${whenText(e.start, e.end)}`);
      for (const g of guests) if (others?.busy.get(g)?.length) out.push(`⚠ ${g} is busy then`);
      return out;
    } catch (e) {
      return [`Could not check for conflicts: ${(e as Error).message}`];
    }
  }

  private async createCard(i: z.infer<typeof createSchema>): Promise<Description> {
    this.google.require("calendar"); // don't ask for approval of an invite that can't be sent
    const ev = buildEvent(i as NewEvent, "preview");
    const guests = ev.attendees ?? [];
    const tz = i.time_zone ?? macZone();
    const local = tz !== macZone() && !ev.start?.date ? `\nYour time: ${whenText(ev.start, ev.end)}` : "";
    const clashes = await this.conflicts(ev, guests.map((g) => g.email!));
    const who = guests.length ? `Invite ${sayPeople(guests.map((g) => g.email!))} to ${i.title}` : `Add ${i.title} to your calendar`;
    const spoken = `${who}, ${spokenWhen(ev.start, tz)}${i.recurrence ? ", repeating" : ""}${sayClash(clashes)}`;
    const card = [
      i.title,
      `When: ${whenText(ev.start, ev.end, tz)}${local}`,
      i.recurrence && `Repeats: ${i.recurrence.replace("RRULE:", "")}`,
      i.calendar_id !== "primary" && `Calendar: ${i.calendar_id}`,
      guests.length && `Guests:\n${guests.map((g) => `  ${g.email}${g.optional ? " (optional)" : ""}`).join("\n")}`,
      i.location && `Where: ${i.location}`,
      ev.conferenceData && "Google Meet link: yes",
      i.reminder_minutes && `Reminders: ${i.reminder_minutes.join(", ")} min before`,
      i.description && `\n${i.description}`,
      "",
      instantOf(ev.start).getTime() < Date.now() && !ev.start?.date && "⚠ This time is in the past",
      ...clashes,
      guests.length ? `Google will email invites to ${count(guests.length)}.` : "No guests, so no invites are sent.",
    ].filter((l) => typeof l === "string").join("\n");
    return { card, spoken };
  }

  private async create(i: z.infer<typeof createSchema>): Promise<string> {
    const body = buildEvent(i as NewEvent, newId());
    const { data } = await this.call((api) =>
      api.events.insert({ calendarId: i.calendar_id, sendUpdates: body.attendees ? "all" : "none", conferenceDataVersion: 1, requestBody: body }),
    );
    const invited = body.attendees ? ` Google is emailing invites to ${body.attendees.map((a) => a.email).join(", ")}.` : "";
    const meet = body.conferenceData && !data.hangoutLink ? " The Meet link is still being created; it will appear in the event." : "";
    return `Event created.${invited}${meet}\n${JSON.stringify(view(data), null, 1)}`;
  }

  private mustOwn(ev: Event): void {
    if (ev.organizer && !ev.organizer.self && !ev.guestsCanModify) {
      throw new Error(`Only the organizer (${ev.organizer.email ?? "someone else"}) can change this event. The user can accept or decline it with calendar_respond, or email the organizer.`);
    }
  }

  /** Work out a change against the live event: what to send, and what to show on the card. */
  private async planUpdate(i: z.infer<typeof updateSchema>) {
    const { picked, ev, series } = await this.target(i);
    this.mustOwn(ev);
    const tz = i.time_zone ?? macZone();
    const body: Event = {};
    const changes: string[] = [];
    let moved: Event | null = null;
    if (i.title !== undefined) (body.summary = i.title), changes.push(`Title: ${i.title}`);
    if (i.start || i.end || i.duration_minutes) {
      const t = series ? rescheduleSeries(ev, picked, i, tz) : reschedule(ev, i, tz);
      Object.assign(body, t);
      moved = t;
      changes.push(`New time${series ? " (first occurrence; the rest follow)" : ""}: ${whenText(t.start, t.end, tz)}`);
    }
    if (i.location !== undefined) (body.location = i.location), changes.push(`Where: ${i.location || "(cleared)"}`);
    if (i.description !== undefined) (body.description = i.description), changes.push(`Description:\n${i.description || "(cleared)"}`);
    const add = guestList(i.add_guests, i.add_optional_guests);
    if (add.length || i.remove_guests.length) {
      if (ev.attendeesOmitted) throw new Error("Google did not return the full guest list, so guests can't be changed safely here. Use Google Calendar.");
      body.attendees = mergeGuests(ev.attendees ?? [], add, i.remove_guests);
      if (add.length) changes.push(`Add: ${add.map((a) => a.email).join(", ")}`);
      if (i.remove_guests.length) changes.push(`Remove: ${i.remove_guests.join(", ")}`);
    }
    if (i.add_meet && !ev.hangoutLink) (body.conferenceData = meetRequest(newId())), changes.push("Add a Google Meet link");
    if (!changes.length) throw new Error("Nothing to change.");
    const guests = people(body.attendees ?? ev.attendees);
    const notified = new Set([...people(ev.attendees), ...guests].map((a) => a.email!.toLowerCase())).size;
    return { ev, series, picked, body, changes, moved, guests, notified };
  }

  private async updateCard(i: z.infer<typeof updateSchema>): Promise<Description> {
    const p = await this.planUpdate(i);
    const clashes = p.moved ? await this.conflicts(p.moved, [], p.ev.id ?? undefined) : [];
    const added = [...i.add_guests, ...i.add_optional_guests];
    const what = [
      p.moved && `move it to ${spokenWhen(p.moved.start, i.time_zone ?? macZone())}${i.end || i.duration_minutes ? " with a new length" : ""}`,
      added.length && `invite ${sayPeople(added)}`,
      i.remove_guests.length && `remove ${sayPeople(i.remove_guests)}`,
      i.title && `rename it to ${i.title}`,
      (i.location !== undefined || i.description !== undefined || i.add_meet) && "update the details",
    ].filter(Boolean);
    return {
      card: [heading(p.picked, p.series), "", ...p.changes, "", ...clashes, p.notified ? `Google will email the update to ${count(p.notified)}.` : "No guests to notify."].join("\n"),
      spoken: `For ${p.series ? "the whole series " : ""}${p.picked.summary ?? "this event"}, ${what.join(", and ")}${sayClash(clashes)}`,
    };
  }

  private async update(i: z.infer<typeof updateSchema>): Promise<string> {
    const p = await this.planUpdate(i);
    const { data } = await this.call((api) =>
      api.events.patch({ calendarId: i.calendar_id, eventId: p.ev.id!, sendUpdates: p.notified ? "all" : "none", conferenceDataVersion: 1, requestBody: p.body }),
    );
    return `Event updated.${p.notified ? " Google is emailing the guests." : ""}\n${JSON.stringify(view(data), null, 1)}`;
  }

  private async planCancel(i: z.infer<typeof refSchema>) {
    const t = await this.target(i);
    if (t.ev.organizer && !t.ev.organizer.self) throw new Error("The user is not the organizer, so they can't cancel this meeting for everyone. Use calendar_respond to decline it.");
    return { ...t, guests: people(t.ev.attendees) };
  }

  private async planRespond(i: z.infer<typeof respondSchema>) {
    const t = await this.target(i);
    if (!t.ev.attendees?.some((a) => a.self)) throw new Error("The user is not on the guest list of this event, so there is nothing to reply to.");
    if (t.ev.attendeesOmitted) throw new Error("Google did not return the full guest list, so replying here isn't safe. Use Google Calendar.");
    return t;
  }

  tools(): AgentTool[] {
    return [
      defineTool({
        name: "calendar_list_calendars",
        description: "List the user's Google calendars (id, name, access).",
        kind: "read",
        schema: z.object({}),
        describe: () => "Google Calendar: list calendars",
        run: async () => {
          const r = await this.call((api) => api.calendarList.list({ maxResults: 100 }));
          return JSON.stringify((r.data.items ?? []).map((c) => ({ id: c.id, name: c.summaryOverride ?? c.summary, main: c.primary ?? false, access: c.accessRole, time_zone: c.timeZone })), null, 1);
        },
      }),
      defineTool({
        name: "calendar_list_events",
        description: "List or search Google Calendar events in a date range, in time order, with guests and their replies. Use it for the user's agenda and to find an event's id.",
        kind: "read",
        schema: z.object({ from: TIME, to: TIME.describe("A bare date includes that whole day"), query: z.string().optional().describe("Words in the title, description or guests"), calendar_id: CAL, max_results: z.number().int().min(1).max(100).default(50) }),
        describe: (i) => `Google Calendar: ${i.from} to ${i.to}${i.query ? ` "${i.query}"` : ""}`,
        run: async (i) => JSON.stringify(await this.list(i), null, 1),
      }),
      defineTool({
        name: "calendar_get_event",
        description: "Read one Google Calendar event in full, including its description.",
        kind: "read",
        schema: z.object({ event_id: z.string(), calendar_id: CAL }),
        describe: () => "Google Calendar: read event",
        run: async (i) => {
          const ev = await this.get(i.calendar_id, i.event_id);
          return JSON.stringify({ ...view(ev), description: ev.description?.slice(0, 10_000), recurrence: ev.recurrence }, null, 1);
        },
      }),
      defineTool({
        name: "calendar_find_free_time",
        description: "Find times when the user and the given guests are all free, within working hours. Reports guests whose calendars are not visible.",
        kind: "read",
        schema: z.object({ from: TIME, to: TIME, duration_minutes: z.number().int().min(5).max(1440).default(30), guests: z.array(z.email()).max(40).default([]), day_start: HHMM.default("09:00"), day_end: HHMM.default("18:00"), include_weekends: z.boolean().default(false) }),
        describe: (i) => `Google Calendar: free time ${i.from} to ${i.to}`,
        run: async (i) => JSON.stringify(await this.freeTime(i), null, 1),
      }),
      defineTool({
        name: "calendar_create_event",
        description: "Create a Google Calendar event or meeting. When there are guests, Google emails each of them a standard invite with Yes/No/Maybe buttons, so no separate email is needed.",
        kind: "write",
        schema: createSchema,
        describe: (i) => this.createCard(i),
        run: (i) => this.create(i),
      }),
      defineTool({
        name: "calendar_update_event",
        description: "Reschedule or edit a Google Calendar event, or add and remove guests. Google emails the guests about the change.",
        kind: "write",
        schema: updateSchema,
        describe: (i) => this.updateCard(i),
        run: (i) => this.update(i),
      }),
      defineTool({
        name: "calendar_cancel_event",
        description: "Cancel (delete) a Google Calendar event the user organizes. Google emails the guests a cancellation.",
        kind: "write",
        schema: refSchema,
        describe: async (i) => {
          const p = await this.planCancel(i);
          return {
            card: `Cancel ${heading(p.picked, p.series)}\n\n${p.guests.length ? `Google will email a cancellation to ${count(p.guests.length)}:\n${p.guests.map((g) => `  ${g.email}`).join("\n")}` : "No guests to notify."}`,
            spoken: `Delete ${p.series ? "the whole series " : ""}${p.picked.summary ?? "this event"}, ${spokenWhen(p.picked.start)}${p.guests.length ? `, and tell ${count(p.guests.length)}` : ""}`,
          };
        },
        run: async (i) => {
          const p = await this.planCancel(i);
          await this.call((api) => api.events.delete({ calendarId: i.calendar_id, eventId: p.ev.id!, sendUpdates: p.guests.length ? "all" : "none" }));
          return `Cancelled.${p.guests.length ? " Google is emailing the guests." : ""}`;
        },
      }),
      defineTool({
        name: "calendar_respond",
        description: "Accept, decline or tentatively accept a meeting the user was invited to.",
        kind: "write",
        schema: respondSchema,
        describe: async (i) => {
          const p = await this.planRespond(i);
          return {
            card: `Reply "${i.response}" to ${heading(p.picked, p.series)}\nOrganizer: ${p.ev.organizer?.email ?? "unknown"}${i.note ? `\nNote: ${i.note}` : ""}`,
            spoken: `Reply ${i.response} to ${p.series ? "the whole series " : ""}${p.picked.summary ?? "this event"}, ${spokenWhen(p.picked.start)}`,
          };
        },
        run: async (i) => {
          const { ev } = await this.planRespond(i);
          const attendees = ev.attendees!.map((a) => (a.self ? { ...a, responseStatus: i.response, ...(i.note ? { comment: i.note } : {}) } : a));
          await this.call((api) => api.events.patch({ calendarId: i.calendar_id, eventId: ev.id!, sendUpdates: "all", requestBody: { attendees } }));
          return `Replied: ${i.response}.`;
        },
      }),
    ];
  }
}

/** Clash lines start with a warning sign; a failed check is only on the card. */
const sayClash = (lines: string[]) => (lines.some((l) => l.startsWith("⚠")) ? ". There is a clash, shown on the card" : "");
const count = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

function heading(ev: Event, series: boolean): string {
  return `${ev.summary ?? "(no title)"}${series ? " — THE WHOLE SERIES" : ""}\n${whenText(ev.start, ev.end)}`;
}

/** What Claude needs to know about an event, without the noise. */
function view(ev: Event) {
  return {
    id: ev.id,
    title: ev.summary ?? "(no title)",
    when: ev.start ? whenText(ev.start, ev.end) : undefined,
    location: ev.location,
    meet: ev.hangoutLink,
    link: ev.htmlLink,
    organizer: ev.organizer?.self ? "the user" : ev.organizer?.email,
    guests: ev.attendees?.map((a) => ({ email: a.email, name: a.displayName, reply: a.responseStatus, ...(a.optional ? { optional: true } : {}), ...(a.self ? { is_user: true } : {}) })),
    recurring: ev.recurringEventId || ev.recurrence ? true : undefined,
  };
}
