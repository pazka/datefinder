import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BLANK, IFNEEDED, MAYBE, NO, YES,
  LIMITS, addDays, daysOf, decodeAnswers, defaultsFor, encodeAnswers, expandFill, extension, heat, normalizeSettings,
  personInWindow, rank, slotsOf, weekday, dayNumber, windowsOf, cleanText,
  defaultFlex, eventLength, suggestRange,
} from "../web/js/model.js";

const base = (over = {}) => normalizeSettings({ ...defaultsFor("day", "2027-03-01"), title: "T", ...over }).value;
const person = (name, map, travel) => ({ name, travel, answers: new Map(Object.entries(map)) });

test("dates are plain calendar dates: weekday and real-date checks", () => {
  assert.equal(weekday(dayNumber("2027-03-01")), 0); // a Monday
  assert.equal(weekday(dayNumber("2027-03-07")), 6); // a Sunday
  assert.ok(Number.isNaN(dayNumber("2027-02-30")));
  assert.ok(Number.isNaN(dayNumber("2027-3-1")));
  assert.equal(addDays("2027-02-28", 1), "2027-03-01");
});

test("settings: validation of every field", () => {
  const ok = normalizeSettings({ ...defaultsFor("days", "2027-03-01"), title: "  Trip  ", length: 4 });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.title, "Trip");
  assert.equal(ok.value.length, 4);
  const bad = (over, field) => {
    const r = normalizeSettings({ ...defaultsFor("days", "2027-03-01"), title: "x", ...over });
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.equal(r.field, field);
  };
  bad({ title: "" }, "title");
  bad({ title: "x".repeat(101) }, "title");
  bad({ description: "y".repeat(2001) }, "description");
  bad({ start: "2027-02-30" }, "start");
  bad({ end: "2027-02-01" }, "end");
  bad({ end: "2028-03-02" }, "end"); // more than 366 days
  bad({ weekdays: "0000000" }, "weekdays");
  bad({ length: 1 }, "length");
  bad({ length: 22 }, "length");
  bad({ travel: "boat" }, "travel");
  bad({ kind: "party" }, "kind");
  bad({ precision: "quarter", parts: "mx" }, "parts");
  // a moment never has travel; a weekend is always 2 days
  assert.equal(normalizeSettings({ ...defaultsFor("moment"), title: "x", travel: "full" }).value.travel, "none");
  assert.equal(normalizeSettings({ ...defaultsFor("weekend"), title: "x", length: 9 }).value.length, 2);
  // parts are kept in the order of the day whatever order they were sent in
  assert.equal(normalizeSettings({ ...defaultsFor("moment"), title: "x", parts: "nm" }).value.parts, "mn");
});

test("text is plain: control and bidi characters removed, lines kept in a description", () => {
  assert.equal(cleanText("a\u0000b‮c", 10), "a bc");
  assert.equal(cleanText("one\r\n\n\n\ntwo", 50, { multiline: true }), "one\n\ntwo");
  assert.equal(cleanText(42, 10), null);
});

test("slots: allowed weekdays only, one per part when the poll has parts", () => {
  const s = base({ start: "2027-03-01", end: "2027-03-07", weekdays: "0000011" });
  assert.deepEqual(daysOf(s), ["2027-03-06", "2027-03-07"]);
  const q = normalizeSettings({ ...defaultsFor("moment", "2027-03-01"), title: "x", end: "2027-03-01", parts: "ae" }).value;
  assert.deepEqual(slotsOf(q), ["2027-03-01:a", "2027-03-01:e"]);
});

test("answers round-trip through their compact string", () => {
  const slots = ["2027-03-01", "2027-03-02", "2027-03-03"];
  const m = new Map([["2027-03-01", YES], ["2027-03-03", NO], ["2027-09-09", MAYBE]]);
  const str = encodeAnswers(slots, m);
  assert.equal(str, "104");
  assert.deepEqual([...decodeAnswers(slots, str)], [["2027-03-01", YES], ["2027-03-03", NO]]);
});

test("quick fills and strokes expand to the poll's own slots only", () => {
  const s = base({ start: "2027-03-01", end: "2027-03-14" });
  const weekends = expandFill(s, { fill: { weekdays: "0000011" } });
  assert.deepEqual(weekends, ["2027-03-06", "2027-03-07", "2027-03-13", "2027-03-14"]);
  assert.deepEqual(expandFill(s, { fill: { from: "2027-03-03", to: "2027-03-01" } }), ["2027-03-01", "2027-03-02", "2027-03-03"]);
  assert.deepEqual(expandFill(s, { slots: ["2027-03-02", "2026-01-01", "2027-03-02"] }), ["2027-03-02"]);
  assert.equal(expandFill(s, { slots: [1] }), null);
  assert.equal(expandFill(s, {}), null);
  // a whole day of a poll with parts = all its enabled parts
  const q = normalizeSettings({ ...defaultsFor("moment", "2027-03-01"), title: "x", end: "2027-03-02", parts: "ae" }).value;
  assert.deepEqual(expandFill(q, { slots: ["2027-03-02"] }), ["2027-03-02:a", "2027-03-02:e"]);
  assert.deepEqual(expandFill(q, { fill: { parts: "e" } }), ["2027-03-01:e", "2027-03-02:e"]);
  // ...and on a poll with parts, a whole day outside the range, or a part the poll does not have, stores nothing
  const men = normalizeSettings({ ...defaultsFor("day", "2027-03-01"), title: "x", end: "2027-03-02", precision: "quarter", parts: "men" }).value;
  assert.deepEqual(expandFill(men, { slots: ["2027-03-02", "2027-06-01", "2027-03-01:a", "2027-06-01:m"] }), ["2027-03-02:m", "2027-03-02:e", "2027-03-02:n"]);
});

test("limits (BRIEF D10c) are accepted at their exact value and refused one past it", () => {
  const ok = (over) => normalizeSettings({ ...defaultsFor("days", "2027-03-01"), title: "T", ...over });
  assert.equal(ok({ length: LIMITS.minDays }).ok, true, "2 days, the guide's minimum");
  assert.equal(ok({ length: LIMITS.minDays - 1 }).error, "bad_length");
  assert.equal(ok({ length: LIMITS.maxDays }).ok, true);
  assert.equal(ok({ length: LIMITS.maxDays + 1 }).error, "bad_length");
  assert.equal(ok({ title: "t".repeat(LIMITS.title) }).ok, true);
  assert.equal(ok({ title: "t".repeat(LIMITS.title + 1) }).error, "title_too_long");
  assert.equal(ok({ description: "d".repeat(LIMITS.description) }).ok, true);
  assert.equal(ok({ description: "d".repeat(LIMITS.description + 1) }).error, "description_too_long");
  assert.equal(cleanText("n".repeat(LIMITS.name), LIMITS.name), "n".repeat(LIMITS.name));
  assert.equal(cleanText("n".repeat(LIMITS.name + 1), LIMITS.name), null);
  assert.equal(ok({ start: "2027-01-01", end: addDays("2027-01-01", LIMITS.spanDays - 1) }).ok, true, "366 days");
  assert.equal(ok({ start: "2027-01-01", end: addDays("2027-01-01", LIMITS.spanDays) }).error, "range_too_long");
  // a stroke of exactly 600 slots (the page cuts long strokes into chunks of 600)
  const year = base({ start: "2027-01-01", end: "2027-12-31" });
  const days = daysOf(year);
  const s600 = [...days, ...days].slice(0, LIMITS.strokeSlots);
  assert.equal(expandFill(year, { slots: s600 }).length, 365);
  assert.equal(expandFill(year, { slots: [...s600, days[0]] }), null);
});

test("a missing title is required, not too long", () => {
  assert.equal(normalizeSettings({ kind: "day", start: "2027-03-01", end: "2027-03-03" }).error, "title_required");
  assert.equal(normalizeSettings({ kind: "day", title: null, start: "2027-03-01", end: "2027-03-03" }).error, "title_required");
});

test("windows: days, weekends (long ones on request) and runs of N days", () => {
  const s = base({ start: "2027-03-01", end: "2027-03-14" });
  assert.equal(windowsOf(s).length, 14);
  const we = { ...s, kind: "weekend", length: 2 };
  assert.deepEqual(windowsOf(we).map((w) => w.days[0]), ["2027-03-06", "2027-03-13"]);
  assert.deepEqual(windowsOf({ ...we, longWeekend: true }).map((w) => w.days[0]),
    ["2027-03-05", "2027-03-06", "2027-03-07", "2027-03-12", "2027-03-13", "2027-03-14"].slice(0, 5));
  const days = { ...s, kind: "days", length: 3, weekdays: "1111100" };
  // Mon-Fri only: runs of 3 cannot cross a weekend
  assert.deepEqual(windowsOf(days).map((w) => w.days[0]), ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-08", "2027-03-09", "2027-03-10"]);
});

test("ranking: fewest impossible first, a blank is impossible, then score; impossible never hides a window", () => {
  const s = base({ start: "2027-03-01", end: "2027-03-04" });
  const people = [
    person("Ana", { "2027-03-01": YES, "2027-03-02": YES, "2027-03-03": MAYBE }), // the 4th left blank
    person("Bo", { "2027-03-01": NO, "2027-03-02": IFNEEDED, "2027-03-03": YES }), // an old "No" on the 1st
    person("Cy", { "2027-03-01": YES, "2027-03-03": YES }), // the 2nd left blank
    person("Dee", {}), // has not answered: not counted anywhere
  ];
  const r = rank(s, people);
  assert.deepEqual(r.windows.map((w) => w.days[0]), ["2027-03-03", "2027-03-01", "2027-03-02", "2027-03-04"]);
  const [first, second, third, last] = r.windows;
  assert.equal(first.score, 2.6); // 0.6 + 1 + 1
  assert.deepEqual(first.who[YES], ["Bo", "Cy"]);
  assert.deepEqual([second.no, second.who[NO], second.score], [1, ["Bo"], 2]); // the old No counts as impossible
  assert.deepEqual([third.no, third.who[NO], third.score], [1, ["Cy"], 1.3]); // Cy's blank 2nd is impossible
  assert.deepEqual([last.no, last.who[NO]], [3, ["Ana", "Bo", "Cy"]]);
  assert.deepEqual(r.waiting, ["Dee"]);
  assert.ok(r.windows.every((w) => w.counts[BLANK] === 0 && !Object.values(w.who).flat().includes("Dee")));
  assert.deepEqual(rank(s, []), { windows: [], total: 0, waiting: [] });
  // nobody answered yet: no window, everyone waits
  assert.deepEqual(rank(s, [person("Dee", {}), person("Eli", {})]), { windows: [], total: 0, waiting: ["Dee", "Eli"] });
});

test("ranking: a window counts as its worst day per person; parts of a day too", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-03" }), kind: "days", length: 2 };
  const p = person("Ana", { "2027-03-01": YES, "2027-03-02": MAYBE, "2027-03-03": YES });
  const allowed = new Set(daysOf(s));
  assert.equal(personInWindow(s, { days: ["2027-03-01", "2027-03-02"] }, p, allowed).status, MAYBE);
  const q = normalizeSettings({ ...defaultsFor("day", "2027-03-01"), title: "x", end: "2027-03-01", precision: "half", parts: "de" }).value;
  const qa = new Set(daysOf(q));
  assert.equal(personInWindow(q, { days: ["2027-03-01"] }, person("a", { "2027-03-01:d": YES, "2027-03-01:e": NO }), qa).status, NO);
  // the worst part, wherever it is in the day (not the last one)
  assert.equal(personInWindow(q, { days: ["2027-03-01"] }, person("a", { "2027-03-01:d": NO, "2027-03-01:e": YES }), qa).status, NO);
  assert.equal(personInWindow(q, { days: ["2027-03-01"] }, person("a", { "2027-03-01:d": MAYBE, "2027-03-01:e": YES }), qa).status, MAYBE);
  const r = rank(q, [person("Ana", { "2027-03-01:d": NO, "2027-03-01:e": YES })]).windows[0];
  assert.deepEqual([r.no, r.counts[YES]], [1, 0]);
  // a part left blank is impossible
  assert.equal(personInWindow(q, { days: ["2027-03-01"] }, person("a", { "2027-03-01:d": YES }), qa).status, NO);
  assert.equal(personInWindow(q, { days: ["2027-03-01"] }, person("a", { "2027-03-01:d": YES, "2027-03-01:e": IFNEEDED }), qa).status, IFNEEDED);
});

test("travel, whole day: impossible the day before or after makes the person impossible; Maybe lowers the score", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-05" }), kind: "days", length: 2, travel: "full" };
  const allowed = new Set(daysOf(s));
  const win = { days: ["2027-03-02", "2027-03-03"] };
  const core = { "2027-03-02": YES, "2027-03-03": YES };
  assert.deepEqual(personInWindow(s, win, person("a", { ...core, "2027-03-01": NO }), allowed), { status: NO, value: 0, travelNo: true });
  assert.equal(personInWindow(s, win, person("a", { ...core, "2027-03-01": YES, "2027-03-04": MAYBE }), allowed).value, 0.6);
  // a blank travel day is impossible too (BRIEF D3)
  assert.deepEqual(personInWindow(s, win, person("a", { ...core, "2027-03-04": YES }), allowed), { status: NO, value: 0, travelNo: true });
  assert.deepEqual(personInWindow(s, win, person("a", { ...core, "2027-03-01": YES, "2027-03-04": YES }), allowed), { status: YES, value: 1, travelNo: false });
  // a travel day outside the poll's days is not asked: it costs nothing
  assert.deepEqual(personInWindow(s, { days: ["2027-03-01", "2027-03-02"] }, person("a", { "2027-03-01": YES, "2027-03-02": YES, "2027-03-03": YES }), allowed),
    { status: YES, value: 1, travelNo: false });
  // a person who travels "none" is not checked at all
  assert.equal(personInWindow(s, win, person("a", { ...core, "2027-03-01": NO }, "none"), allowed).status, YES);
});

test("ranking: each window names the people its travel day turns into a No", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-06" }), kind: "days", length: 2, travel: "full" };
  const core = { "2027-03-03": YES, "2027-03-04": YES };
  const people = [
    person("Ana", { ...core, "2027-03-02": NO }), // can come, but not travel the day before
    person("Bo", { ...core, "2027-03-05": NO }), // nor the day after
    person("Cy", { ...core, "2027-03-02": NO }, "none"), // does not travel: not a No
    person("Dee", { "2027-03-03": NO, "2027-03-04": YES }), // a No in the window itself, not for travel
  ];
  const w = rank(s, people).windows.find((x) => x.days[0] === "2027-03-03");
  assert.deepEqual(w.travelNo, ["Ana", "Bo"]);
  assert.deepEqual(w.who[NO], ["Ana", "Bo", "Dee"]);
  assert.deepEqual(rank(s, people.slice(2)).windows.find((x) => x.days[0] === "2027-03-03").travelNo, []);
});

test("extension: up to 3 days on each side, all of them kept; only for several days", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-20" }), kind: "days", length: 2 };
  const allowed = new Set(daysOf(s));
  const free = {};
  for (let d = "2027-03-07"; d <= "2027-03-14"; d = addDays(d, 1)) free[d] = YES;
  const people = [person("Ana", free), person("Bo", free)];
  const e = extension(s, { days: ["2027-03-10", "2027-03-11"] }, people, allowed);
  assert.deepEqual(e.best, { from: "2027-03-07", to: "2027-03-14", length: 8, kept: 2, of: 2 });
  // weekend and single-day polls never get an extension (no "↔" in the recap)
  const we = { ...base({ start: "2027-03-05", end: "2027-03-14" }), kind: "weekend", length: 2 };
  const all = {};
  for (let d = "2027-03-05"; d <= "2027-03-14"; d = addDays(d, 1)) all[d] = YES;
  for (const poll of [we, base({ start: "2027-03-05", end: "2027-03-14" })]) {
    const w = rank(poll, [person("Ana", all), person("Bo", all)]).windows;
    assert.ok(w.length > 0, poll.kind);
    assert.ok(w.every((x) => x.extend === undefined), poll.kind);
  }
  assert.ok(rank(s, people).windows[0].extend, "several days do");
});

test("travel, half a day: neighbour parts with parts, half weight without", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-05" }), kind: "days", length: 2, travel: "half" };
  const allowed = new Set(daysOf(s));
  const win = { days: ["2027-03-02", "2027-03-03"] };
  const r = personInWindow(s, win, person("a", { "2027-03-02": YES, "2027-03-03": YES, "2027-03-01": NO, "2027-03-04": YES }), allowed);
  assert.deepEqual(r, { status: YES, value: 0.5, travelNo: false });
  // the day after left blank: impossible there too, still only half weight
  assert.deepEqual(personInWindow(s, win, person("a", { "2027-03-02": YES, "2027-03-03": YES, "2027-03-01": YES }), allowed), { status: YES, value: 0.5, travelNo: false });
  const q = { ...s, precision: "quarter", parts: "maen" };
  const qa = new Set(daysOf(q));
  const full = (d, v) => Object.fromEntries("maen".split("").map((p) => [`${d}:${p}`, v]));
  const core = { ...full("2027-03-02", YES), ...full("2027-03-03", YES), "2027-03-01:n": YES, "2027-03-04:m": YES };
  // the evening before is not the night before: only the LAST enabled part counts
  assert.equal(personInWindow(q, win, person("a", { ...core, "2027-03-01:e": NO }), qa).status, YES);
  assert.equal(personInWindow(q, win, person("a", { ...core, "2027-03-01:n": NO }), qa).status, NO);
  assert.equal(personInWindow(q, win, person("a", { ...core, "2027-03-04:m": MAYBE }), qa).value, 0.6);
  // the first part of the day after left blank is impossible
  const { "2027-03-04:m": _, ...noMorning } = core;
  assert.equal(personInWindow(q, win, person("a", noMorning), qa).travelNo, true);
});

test("several days: how far the best window stretches, and who drops out", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-10" }), kind: "days", length: 2 };
  const range = (from, to, v) => {
    const o = {};
    for (let d = from; d <= to; d = addDays(d, 1)) o[d] = v;
    return o;
  };
  const people = [
    person("Ana", range("2027-03-03", "2027-03-07", YES)),
    person("Bo", { ...range("2027-03-04", "2027-03-07", YES), "2027-03-03": NO }),
    person("Cy", range("2027-03-04", "2027-03-05", YES)),
  ];
  const [best] = rank(s, people).windows;
  assert.deepEqual(best.days, ["2027-03-04", "2027-03-05"]);
  // all three can make the 4th-5th; nobody else keeps everyone, so no longer stretch keeps all 3
  assert.equal(best.extend.of, 3);
  assert.equal(best.extend.best, null);
  assert.deepEqual(best.extend.after.map((x) => x.kept), [2, 2, 0]);
  assert.deepEqual(best.extend.before.map((x) => x.kept), [1, 0, 0]);
  assert.deepEqual(best.extend.drop["2027-03-06"], ["Cy"]);
  // without Cy, the window stretches to the 7th for both
  const two = rank(s, people.slice(0, 2)).windows[0];
  assert.deepEqual(two.extend.best, { from: "2027-03-04", to: "2027-03-07", length: 4, kept: 2, of: 2 });
});

test("the recap picks windows that do not overlap", () => {
  const s = { ...base({ start: "2027-03-01", end: "2027-03-06" }), kind: "days", length: 2 };
  const p = person("a", { "2027-03-01": YES, "2027-03-02": YES, "2027-03-03": YES, "2027-03-04": YES, "2027-03-05": YES, "2027-03-06": YES });
  const w = rank(s, [p]).windows;
  assert.deepEqual(w.map((x) => x.days.join(",")), ["2027-03-01,2027-03-02", "2027-03-03,2027-03-04", "2027-03-05,2027-03-06"]);
});

test("moments rank single parts of a day", () => {
  const s = normalizeSettings({ ...defaultsFor("moment", "2027-03-01"), title: "x", end: "2027-03-02", parts: "ae" }).value;
  const r = rank(s, [person("a", { "2027-03-02:e": YES, "2027-03-01:a": MAYBE }), person("b", { "2027-03-02:e": YES })]);
  assert.equal(r.windows[0].slot, "2027-03-02:e");
  assert.equal(r.windows[0].score, 2);
});

test("heat: counts per status and score per slot over the people who answered; blanks are impossible", () => {
  const s = base({ start: "2027-03-01", end: "2027-03-02" });
  const h = heat(s, [person("a", { "2027-03-01": YES }), person("b", { "2027-03-01": NO }), person("c", {})]);
  // counts[0] = has not answered, counts[4] = impossible (an old No, or a blank of someone who answered)
  assert.deepEqual(h.get("2027-03-01"), { counts: [1, 1, 0, 0, 1], score: 0.5, people: 2 });
  assert.deepEqual(h.get("2027-03-02"), { counts: [1, 0, 0, 0, 2], score: 0, people: 2 });
  // nobody answered: nothing to colour
  assert.deepEqual(heat(s, [person("c", {})]).get("2027-03-01"), { counts: [1, 0, 0, 0, 0], score: 0, people: 0 });
});

test("suggested dates: around a date, give or take, stretched by the event's length (D26)", () => {
  const today = "2027-01-04";
  const day = defaultsFor("day", today);
  // a single day: +/- the flexibility
  assert.deepEqual(suggestRange(day, "2027-03-15", "w1", today), { start: "2027-03-08", end: "2027-03-22" });
  assert.equal(defaultFlex(day), "w2");
  // a 5-day trip: the last start that still fits is around + flex, so the range ends 4 days later
  const trip = { ...defaultsFor("days", today), length: 5 };
  assert.equal(eventLength(trip), 5);
  assert.deepEqual(suggestRange(trip, "2027-07-15", "m1", today), { start: "2027-06-15", end: "2027-08-18" });
  assert.equal(defaultFlex({ ...trip, length: 10 }), "m2");
  // a weekend lasts 2 days, a long one 3
  const we = defaultsFor("weekend", today);
  assert.equal(eventLength(we), 2);
  assert.equal(eventLength({ ...we, longWeekend: true }), 3);
  assert.deepEqual(suggestRange(we, "2027-05-01", "m1", today), { start: "2027-04-01", end: "2027-06-01" });
  // never before today; an approximate date in the past means "from today"
  assert.deepEqual(suggestRange(day, "2027-01-06", "w2", today), { start: today, end: "2027-01-20" });
  assert.deepEqual(suggestRange(day, "2026-06-01", "w1", today), { start: today, end: "2027-01-11" });
  // at least the event's length plus a week to choose from
  assert.deepEqual(suggestRange({ ...trip, length: 21 }, today, "w1", today), { start: today, end: "2027-01-31" });
  // the result is always a valid poll range
  for (const f of ["w1", "w2", "m1", "m2"]) {
    const r = suggestRange({ ...trip, length: 21 }, "2027-12-31", f, today);
    assert.ok(normalizeSettings({ ...trip, length: 21, title: "x", ...r }).ok, f);
  }
});

test("ranking order, each rule alone: fewest impossible, then score, then earliest", () => {
  const s = base({ start: "2027-03-01", end: "2027-03-02" });
  const order = (people) => rank(s, people).windows.map((w) => w.days[0]);
  // same No (none), different score: the higher score first even though it is later
  assert.deepEqual(
    order([person("Ana", { "2027-03-01": YES, "2027-03-02": YES }), person("Bo", { "2027-03-01": MAYBE, "2027-03-02": YES })]),
    ["2027-03-02", "2027-03-01"],
  );
  // a higher score does not beat fewer impossible: 3 Yes and 2 blanks (impossible) lose to 5 Maybe
  const yesThenMaybe = { "2027-03-01": YES, "2027-03-02": MAYBE };
  const people = [
    person("Ana", yesThenMaybe), person("Bo", yesThenMaybe), person("Cy", yesThenMaybe),
    person("Dan", { "2027-03-02": MAYBE }), person("Eve", { "2027-03-02": MAYBE }),
  ];
  const r = rank(s, people).windows;
  assert.deepEqual(r.map((w) => [w.days[0], w.no, w.score]), [["2027-03-02", 0, 3], ["2027-03-01", 2, 3]]);
  // someone who has not answered changes nothing
  assert.deepEqual(rank(s, [...people, person("Zed", {})]).windows.map((w) => [w.days[0], w.no, w.score]), [["2027-03-02", 0, 3], ["2027-03-01", 2, 3]]);
  // everything equal: the earliest first
  assert.deepEqual(order([person("Ana", { "2027-03-01": YES, "2027-03-02": YES })]), ["2027-03-01", "2027-03-02"]);
});

test("travel: an answer on a day the range no longer covers (hidden by an edit) does not count", () => {
  const s = normalizeSettings({ ...defaultsFor("days", "2027-03-01"), title: "T", start: "2027-03-05", end: "2027-03-10", length: 2, travel: "full" }).value;
  const answers = { "2027-03-04": NO }; // kept from before the range moved, not shown, not asked
  for (const d of ["05", "06", "07", "08", "09", "10"]) answers[`2027-03-${d}`] = YES;
  const ana = person("Ana", answers);
  assert.deepEqual(personInWindow(s, { days: ["2027-03-05", "2027-03-06"] }, ana, new Set(daysOf(s))), { status: YES, value: 1, travelNo: false });
  const r = rank(s, [ana]).windows;
  assert.deepEqual(r.map((w) => w.days.join(" ")), ["2027-03-05 2027-03-06", "2027-03-07 2027-03-08", "2027-03-09 2027-03-10"]);
  assert.ok(r.every((w) => w.no === 0 && !w.travelNo.length));
});

test("travel: half a day on a poll with parts: a part the range no longer covers (hidden) does not count, before or after", () => {
  const s = normalizeSettings({ ...defaultsFor("days", "2027-03-01"), title: "T", start: "2027-03-05", end: "2027-03-10", length: 2, precision: "half", parts: "de", travel: "half" }).value;
  assert.deepEqual([s.precision, s.parts, s.travel], ["half", "de", "half"]);
  const yes = {};
  for (const d of ["05", "06", "07", "08", "09", "10"]) for (const p of "de") yes[`2027-03-${d}:${p}`] = YES;
  const days = (r) => r.map((w) => w.days.join(" "));
  const all = ["2027-03-05 2027-03-06", "2027-03-07 2027-03-08", "2027-03-09 2027-03-10"];
  // the evening before the range (kept from an edit that moved the start; nobody can see or change it)
  const before = person("Ana", { ...yes, "2027-03-04:e": NO });
  assert.deepEqual(personInWindow(s, { days: ["2027-03-05", "2027-03-06"] }, before, new Set(daysOf(s))), { status: YES, value: 1, travelNo: false });
  assert.deepEqual(days(rank(s, [before]).windows), all);
  // the morning after the range (an edit that moved the end)
  const after = person("Ana", { ...yes, "2027-03-11:d": NO });
  assert.deepEqual(personInWindow(s, { days: ["2027-03-09", "2027-03-10"] }, after, new Set(daysOf(s))), { status: YES, value: 1, travelNo: false });
  assert.deepEqual(days(rank(s, [after]).windows), all);
  // control: inside the range, the same evening does count
  const inside = person("Ana", { ...yes, "2027-03-06:e": NO });
  assert.equal(personInWindow(s, { days: ["2027-03-07", "2027-03-08"] }, inside, new Set(daysOf(s))).travelNo, true);
});

test("settings: 'long weekends too' is kept on a weekend poll (3 days), dropped on every other kind", () => {
  const we = normalizeSettings({ ...defaultsFor("weekend", "2027-03-01"), title: "W", longWeekend: true }).value;
  assert.equal(we.longWeekend, true);
  assert.equal(eventLength(we), 3);
  assert.equal(normalizeSettings({ ...defaultsFor("weekend", "2027-03-01"), title: "W" }).value.longWeekend, false);
  assert.equal(normalizeSettings({ ...defaultsFor("weekend", "2027-03-01"), title: "W", longWeekend: false }).value.longWeekend, false);
  for (const kind of ["moment", "day", "days"]) {
    const v = normalizeSettings({ ...defaultsFor(kind, "2027-03-01"), title: "W", longWeekend: true }).value;
    assert.equal(v.longWeekend, false, kind);
  }
});

test("settings: numbers must be whole; a non-text name or title is missing, not too long", () => {
  const days = { ...defaultsFor("days", "2027-03-01"), title: "T" };
  for (const length of [2.5, "2.5", null, 0, 32]) assert.deepEqual(normalizeSettings({ ...days, length }), { ok: false, field: "length", error: "bad_length" }, String(length));
  assert.equal(normalizeSettings({ ...days, length: 3 }).ok, true);
  for (const title of [5, {}, []]) assert.deepEqual(normalizeSettings({ ...days, title }), { ok: false, field: "title", error: "title_required" }, JSON.stringify(title));
});

test("give or take (D26): two weeks for a moment or a day, a month for a weekend or a trip under a week, two months from a week", () => {
  const today = "2027-01-04";
  assert.equal(defaultFlex(defaultsFor("moment", today)), "w2");
  assert.equal(defaultFlex(defaultsFor("day", today)), "w2");
  assert.equal(defaultFlex(defaultsFor("weekend", today)), "m1");
  assert.equal(defaultFlex({ ...defaultsFor("weekend", today), longWeekend: true }), "m1");
  for (const [length, flex] of [[2, "m1"], [6, "m1"], [7, "m2"], [8, "m2"], [21, "m2"]]) {
    assert.equal(defaultFlex({ ...defaultsFor("days", today), length }), flex, `${length} days`);
  }
});

test("quota notice: nothing until 5 or fewer polls are left, then the count, then the next date (owner, 2026-12-29)", async () => {
  const { quotaNotice, QUOTA_WARN } = await import("../web/js/model.js");
  assert.equal(QUOTA_WARN, 5);
  assert.equal(quotaNotice(null), null);
  assert.equal(quotaNotice({ used: 0, left: 10, max: 10 }), null);
  assert.equal(quotaNotice({ used: 4, left: 6, max: 10 }), null);
  assert.deepEqual(quotaNotice({ used: 5, left: 5, max: 10 }), { key: "quotaLeft", vars: { left: 5, max: 10 } });
  assert.deepEqual(quotaNotice({ used: 9, left: 1, max: 10 }), { key: "quotaLeft", vars: { left: 1, max: 10 } });
  assert.deepEqual(quotaNotice({ used: 10, left: 0, max: 10, nextAt: 123 }), { key: "quotaNone", vars: { max: 10 }, nextAt: 123 });
});

test("quota texts: both languages tell how to get more polls and never hard-code the limit", async () => {
  const { DICT } = await import("../web/js/i18n.js");
  for (const lang of ["en", "fr"]) {
    for (const k of ["quotaLeft", "quotaNone", "error_quota_reached"]) {
      const s = DICT[lang][k];
      assert.ok(/admin/i.test(s), `${lang}.${k} does not say to contact the admin`);
      assert.ok(!/\b5\b/.test(s), `${lang}.${k} still says 5`);
    }
  }
});

test("config: 10 polls per address by default (owner, 2026-12-29)", async () => {
  const { loadConfig } = await import("../server/config.js");
  assert.equal(loadConfig({}).pollsPerIp, 10);
  assert.equal(loadConfig({ APP_POLLS_PER_IP: "3" }).pollsPerIp, 3);
});
