import { describe, expect, it } from "vitest";
import { buildEvent, freeSlots, mergeGuests, reschedule, rescheduleSeries, times, toInstant, toWall, whenText } from "../src/main/connectors/calendarEvent";
import { dedupe, matches, parseAddresses } from "../src/main/connectors/contactMatch";
import { googleErrorMessage, hasService, SCOPES } from "../src/main/connectors/googleScopes";

const IST = "Asia/Kolkata";
const base = { title: "Sync", start: "2026-12-29T16:00", time_zone: IST, guests: [], optional_guests: [] };

describe("times", () => {
  it("converts between wall time and instants, across daylight saving", () => {
    expect(toInstant("2026-12-29T16:00", IST).toISOString()).toBe("2026-12-29T10:30:00.000Z");
    expect(toInstant("2026-03-08T09:00", "America/New_York").toISOString()).toBe("2026-03-08T13:00:00.000Z");
    expect(toWall(new Date("2026-12-29T20:00:00Z"), IST)).toBe("2026-12-30T01:30:00");
  });
  it("rejects impossible dates and an end before the start", () => {
    expect(() => toInstant("2026-02-31", IST)).toThrow(/valid/);
    expect(() => times("2026-12-29T16:00", "2026-12-29T15:00", undefined, IST)).toThrow(/after/);
    expect(() => times("2026-12-29", "2026-12-28", undefined, IST)).toThrow(/before/);
  });
});

describe("buildEvent", () => {
  it("defaults to 30 minutes, with no Meet link when there are no guests", () => {
    const e = buildEvent(base, "r");
    expect(e.end).toEqual({ dateTime: "2026-12-29T16:30:00", timeZone: IST });
    expect(e.conferenceData).toBeUndefined();
    expect(e.attendees).toBeUndefined();
  });
  it("adds Meet with guests unless told not to, and drops duplicate guests", () => {
    const g = { ...base, guests: ["a@x.com"], optional_guests: ["A@x.com", "b@x.com"] };
    expect(buildEvent(g, "r").conferenceData?.createRequest?.requestId).toBe("r");
    expect(buildEvent(g, "r").attendees).toEqual([{ email: "a@x.com" }, { email: "b@x.com", optional: true }]);
    expect(buildEvent({ ...g, meet: false }, "r").conferenceData).toBeUndefined();
  });
  it("all-day: the last day is included", () => {
    const e = buildEvent({ ...base, start: "2026-12-30", end: "2026-12-31", recurrence: "RRULE:FREQ=YEARLY" }, "r");
    expect([e.start, e.end]).toEqual([{ date: "2026-12-30" }, { date: "2027-01-01" }]);
    expect(e.recurrence).toEqual(["RRULE:FREQ=YEARLY"]);
    expect(whenText(e.start, e.end)).toBe("Wednesday, 30 December 2026 to Thursday, 31 December 2026 (all day)");
  });
});

describe("changing events", () => {
  const ev = { start: { dateTime: "2026-12-29T16:00:00+05:30" }, end: { dateTime: "2026-12-29T17:00:00+05:30" } };
  it("moving the start keeps the length", () => {
    const t = reschedule(ev, { start: "2026-12-30T10:00" }, IST);
    expect([t.start.dateTime, t.end.dateTime]).toEqual(["2026-12-30T10:00:00", "2026-12-30T11:00:00"]);
  });
  it("switching to all-day clears the time", () => {
    expect(reschedule(ev, { start: "2026-12-30" }, IST).start).toEqual({ date: "2026-12-30", dateTime: null, timeZone: null });
  });
  it("a series keeps its own first date", () => {
    const master = { start: { dateTime: "2026-12-01T16:00:00+05:30" }, end: { dateTime: "2026-12-01T17:00:00+05:30" } };
    expect(rescheduleSeries(master, ev, { start: "2026-12-29T18:00" }, IST).start.dateTime).toBe("2026-12-01T18:00:00");
    expect(() => rescheduleSeries(master, ev, { start: "2026-12-30T18:00" }, IST)).toThrow(/time of day/);
  });
  it("guest changes keep existing replies", () => {
    const cur = [{ email: "a@x.com", responseStatus: "accepted" }, { email: "b@x.com" }];
    expect(mergeGuests(cur, [{ email: "A@x.com" }, { email: "c@x.com" }], ["B@x.com"])).toEqual([cur[0], { email: "c@x.com" }]);
    expect(() => mergeGuests(cur, [], ["z@x.com"])).toThrow(/not on/);
  });
});

it("free slots skip overlapping busy times, short gaps and weekends", () => {
  const at = (s: string) => toInstant(s, IST);
  const busy = [["2027-01-01T10:00", "2027-01-01T12:00"], ["2027-01-01T11:00", "2027-01-01T11:30"], ["2027-01-01T12:15", "2027-01-01T17:00"]].map(([a, b]) => ({ start: at(a), end: at(b) }));
  const slots = freeSlots(busy, { start: at("2027-01-01"), end: at("2027-01-03T23:59") }, { minutes: 30, dayStart: "09:00", dayEnd: "18:00", weekends: false, tz: IST });
  expect(slots.map((s) => [toWall(s.start, IST), toWall(s.end, IST)])).toEqual([
    ["2027-01-01T09:00:00", "2027-01-01T10:00:00"],
    ["2027-01-01T17:00:00", "2027-01-01T18:00:00"],
  ]);
});

describe("contacts", () => {
  it("parses headers with quoted commas", () => {
    expect(parseAddresses('"Shah, Rahul" <rahul@x.com>, b@x.com')).toEqual([{ name: "Shah, Rahul", email: "rahul@x.com" }, { name: "", email: "b@x.com" }]);
  });
  it("matches every word and merges duplicates", () => {
    expect(matches("rahul shah", { name: "Shah, Rahul", email: "r@x.com" })).toBe(true);
    expect(matches("rahul", { name: "Priya", email: "p@x.com" })).toBe(false);
    expect(dedupe([{ name: "", email: "R@x.com", source: "past email" }, { name: "Rahul", email: "r@x.com", source: "contacts" }])).toEqual([{ name: "Rahul", email: "R@x.com", sources: ["past email", "contacts"] }]);
  });
});

describe("google permissions", () => {
  it("knows which services a token covers", () => {
    expect(hasService(undefined, "gmail")).toBe(true);
    expect(hasService(undefined, "calendar")).toBe(false);
    expect(hasService(SCOPES.join(" "), "contacts")).toBe(true);
    expect(hasService(SCOPES.filter((s) => !s.endsWith("calendar.readonly")).join(" "), "calendar")).toBe(false);
  });
  it("explains common failures", () => {
    const e = { response: { data: { error: { message: "x", details: [{ reason: "SERVICE_DISABLED", metadata: { activationUrl: "https://enable.me" } }] } } } };
    expect(googleErrorMessage(e, "calendar")).toMatch(/not enabled.*https:\/\/enable\.me/);
    expect(googleErrorMessage({ response: { data: { error: "invalid_grant" } } }, "gmail")).toMatch(/expired/);
  });
});
