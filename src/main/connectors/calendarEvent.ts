import type { calendar_v3 } from "googleapis";

/** Pure calendar logic: times, event bodies, guest lists, free slots. No Electron import, so it can be unit tested. */

type Event = calendar_v3.Schema$Event;
type Attendee = calendar_v3.Schema$EventAttendee;
type EventTime = calendar_v3.Schema$EventDateTime;

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;
export const macZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const isDate = (s: string) => DATE_RE.test(s);

/** Wall-clock time in a zone, as YYYY-MM-DDTHH:MM:SS. */
export function toWall(d: Date, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** The instant at which clocks in `tz` show this wall time. A bare date means midnight. */
export function toInstant(wall: string, tz: string): Date {
  const full = isDate(wall) ? `${wall}T00:00:00` : wall.length === 16 ? `${wall}:00` : wall;
  const utc = Date.parse(`${full}Z`);
  // Date.parse rolls some impossible dates over (31 February), so compare what came back.
  if (Number.isNaN(utc) || new Date(utc).toISOString().slice(0, 19) !== full) throw new Error(`Not a valid date or time: ${wall}`);
  const offset = (t: number) => Date.parse(`${toWall(new Date(t), tz)}Z`) - t;
  const guess = utc - offset(utc);
  return new Date(utc - offset(guess));
}

export function addDays(date: string, n: number): string {
  return new Date(toInstant(date, "UTC").getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

/** `end` for all-day events is the last day, inclusive (Google's own end date is exclusive). */
export function times(start: string, end: string | undefined, minutes: number | undefined, tz: string): { start: EventTime; end: EventTime } {
  const from = toInstant(start, tz);
  if (isDate(start)) {
    if (end && !isDate(end)) throw new Error("An all-day event needs an end date without a time.");
    const last = end ?? start;
    if (last < start) throw new Error("The end is before the start.");
    return { start: { date: start }, end: { date: addDays(last, 1) } };
  }
  if (end && isDate(end)) throw new Error("A timed event needs an end with a time.");
  const to = end ? toInstant(end, tz) : new Date(from.getTime() + (minutes ?? 30) * 60_000);
  if (to <= from) throw new Error("The end must be after the start.");
  return { start: { dateTime: toWall(from, tz), timeZone: tz }, end: { dateTime: toWall(to, tz), timeZone: tz } };
}

/** The instant of a Google event time, which may carry an offset or a separate zone. */
export function instantOf(t: EventTime | undefined, tz = macZone()): Date {
  if (t?.dateTime) return /(Z|[+-]\d{2}:\d{2})$/.test(t.dateTime) ? new Date(t.dateTime) : toInstant(t.dateTime, t.timeZone ?? tz);
  return toInstant(t?.date ?? "", tz);
}

export function whenText(start: EventTime | undefined, end: EventTime | undefined, tz = macZone()): string {
  const day = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  if (start?.date) {
    const last = addDays(end?.date ?? addDays(start.date, 1), -1);
    const first = day(toInstant(start.date, "UTC"), "UTC");
    return last > start.date ? `${first} to ${day(toInstant(last, "UTC"), "UTC")} (all day)` : `${first} (all day)`;
  }
  const time = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  const a = instantOf(start, tz);
  const b = instantOf(end, tz);
  const sameDay = day(a, tz) === day(b, tz);
  return `${day(a, tz)}, ${time(a)} – ${sameDay ? "" : `${day(b, tz)}, `}${time(b)} (${tz})`;
}

/** The start only, for reading aloud: "Tuesday 29 December at 4:00 PM". */
export function spokenWhen(start: EventTime | undefined, tz = macZone()): string {
  const day = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long" }).format(d).replace(",", "");
  if (start?.date) return `${day(toInstant(start.date, "UTC"), "UTC")}, all day`;
  const at = instantOf(start, tz);
  return `${day(at, tz)} at ${new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(at)}`;
}

export interface NewEvent {
  title: string;
  start: string;
  end?: string;
  duration_minutes?: number;
  time_zone?: string;
  guests: string[];
  optional_guests: string[];
  location?: string;
  description?: string;
  meet?: boolean;
  reminder_minutes?: number[];
  recurrence?: string;
}

const sameEmail = (a: string | null | undefined, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

export function guestList(required: string[], optional: string[]): Attendee[] {
  const out: Attendee[] = [];
  for (const [list, opt] of [[required, false], [optional, true]] as const) {
    for (const email of list) if (!out.some((a) => sameEmail(a.email, email))) out.push(opt ? { email, optional: true } : { email });
  }
  return out;
}

export const meetRequest = (requestId: string): calendar_v3.Schema$ConferenceData => ({ createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } });

export function buildEvent(i: NewEvent, requestId: string): Event {
  const t = times(i.start, i.end, i.duration_minutes, i.time_zone ?? macZone());
  const attendees = guestList(i.guests, i.optional_guests);
  const meet = i.meet ?? (attendees.length > 0 && !t.start.date); // a video link by default when people are invited
  return {
    summary: i.title,
    ...t,
    ...(attendees.length ? { attendees } : {}),
    ...(i.location ? { location: i.location } : {}),
    ...(i.description ? { description: i.description } : {}),
    ...(meet ? { conferenceData: meetRequest(requestId) } : {}),
    ...(i.recurrence ? { recurrence: [i.recurrence] } : {}),
    ...(i.reminder_minutes ? { reminders: { useDefault: false, overrides: i.reminder_minutes.map((minutes) => ({ method: "popup", minutes })) } } : {}),
  };
}

/** Add and remove guests while keeping everyone else's entry, including their reply. */
export function mergeGuests(current: Attendee[], add: Attendee[], remove: string[]): Attendee[] {
  for (const r of remove) if (!current.some((a) => sameEmail(a.email, r))) throw new Error(`${r} is not on the guest list.`);
  const kept = current.filter((a) => !remove.some((r) => sameEmail(a.email, r)));
  return [...kept, ...add.filter((n) => !kept.some((a) => sameEmail(a.email, n.email ?? "")))];
}

/** Everyone Google will email: not the user, and not meeting rooms. */
export const people = (list: Attendee[] | undefined) => (list ?? []).filter((a) => !a.self && !a.resource);

/** New times for an existing event. Moving only the start keeps the length. */
export function reschedule(ev: Event, i: { start?: string; end?: string; duration_minutes?: number }, tz: string): { start: EventTime; end: EventTime } {
  const allDay = Boolean(ev.start?.date);
  const start = i.start ?? (allDay ? ev.start!.date! : toWall(instantOf(ev.start), tz));
  let { end, duration_minutes: minutes } = i;
  if (!end && !minutes) {
    const ms = instantOf(ev.end, "UTC").getTime() - instantOf(ev.start, "UTC").getTime();
    if (isDate(start) && allDay) end = addDays(start, Math.round(ms / 86_400_000) - 1);
    else if (!isDate(start) && !allDay) minutes = ms / 60_000;
  }
  const t = times(start, end, minutes, tz);
  // A patch merges fields, so clear the form (date or dateTime) that no longer applies.
  return t.start.date
    ? { start: { ...t.start, dateTime: null, timeZone: null }, end: { ...t.end, dateTime: null, timeZone: null } }
    : { start: { ...t.start, date: null }, end: { ...t.end, date: null } };
}

/**
 * A new time of day for a whole series. The series keeps its own first date: using the date of the occurrence the
 * user picked would drop every earlier occurrence.
 */
export function rescheduleSeries(master: Event, occurrence: Event, i: { start?: string; end?: string; duration_minutes?: number }, tz: string): { start: EventTime; end: EventTime } {
  if (master.start?.date || (i.start && isDate(i.start))) throw new Error("Changing the days of a whole all-day series is not supported. Cancel the series and create a new one.");
  const picked = toWall(instantOf(occurrence.start), tz).slice(0, 10);
  if ((i.start && i.start.slice(0, 10) !== picked) || (i.end && i.end.slice(0, 10) !== picked)) {
    throw new Error(`Only the time of day can change for a whole series, so start and end must be on ${picked}. To move it to other days, cancel the series and create a new one.`);
  }
  const first = toWall(instantOf(master.start), tz).slice(0, 10);
  const onFirst = (s?: string) => (s ? `${first}${s.slice(10)}` : undefined);
  return reschedule(master, { ...i, start: onFirst(i.start), end: onFirst(i.end) }, tz);
}

export interface Span { start: Date; end: Date }

/** Gaps of at least `minutes` inside working hours, day by day. */
export function freeSlots(busy: Span[], range: Span, o: { minutes: number; dayStart: string; dayEnd: string; weekends: boolean; tz: string }): Span[] {
  const sorted = [...busy].sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: Span[] = [];
  const lastDay = toWall(range.end, o.tz).slice(0, 10);
  for (let day = toWall(range.start, o.tz).slice(0, 10); day <= lastDay; day = addDays(day, 1)) {
    const weekday = toInstant(day, "UTC").getUTCDay();
    if (!o.weekends && (weekday === 0 || weekday === 6)) continue;
    let cursor = Math.max(toInstant(`${day}T${o.dayStart}`, o.tz).getTime(), range.start.getTime());
    const close = Math.min(toInstant(`${day}T${o.dayEnd}`, o.tz).getTime(), range.end.getTime());
    const add = (to: number) => {
      if (to - cursor >= o.minutes * 60_000) out.push({ start: new Date(cursor), end: new Date(to) });
    };
    for (const b of sorted) {
      if (b.end.getTime() <= cursor) continue;
      if (b.start.getTime() >= close) break;
      add(b.start.getTime());
      cursor = b.end.getTime();
    }
    add(close);
  }
  return out;
}
