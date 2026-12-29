/**
 * datefinder model: pure logic shared by the browser and the server (no DOM, no I/O).
 * - poll settings: validation and defaults (`normalizeSettings`)
 * - the poll's slots: one per allowed day, or one per allowed day and enabled part of the day (`slotsOf`)
 * - quick fills and strokes expanded to slots (`expandFill`)
 * - the group view: per day / part counts and score (`heat`)
 * - the recap: ranked windows, their possible extension and travel time (`rank`)
 * Dates are plain calendar dates "YYYY-MM-DD" (BRIEF D19): computed in UTC, never in a time zone.
 */

export const BLANK = 0;
export const YES = 1;
export const MAYBE = 2;
export const IFNEEDED = 3;
export const NO = 4;
export const STATUSES = [YES, MAYBE, IFNEEDED, NO];
/**
 * Blank = impossible (owner, 2026-12-21, BRIEF D3): once a person has filled anything, every slot they
 * left blank counts as NO. A person who has filled nothing has not answered yet and is left out of the
 * recap and the heat. NO (4) is no longer painted by the page; answers saved with it before still count
 * as impossible, and the API still accepts it.
 */
export const VALUE = [0, 1, 0.6, 0.3, 0];
/** How bad a status is when a person's window takes its worst day: No, then blank, then If needed... */
const BADNESS = [3, 0, 1, 2, 4];

export const KINDS = ["moment", "day", "weekend", "days"];
export const PRECISIONS = { day: "", half: "de", quarter: "maen" };
export const TRAVELS = ["none", "half", "full"];

/** The guide says nothing about the creation quota until this many polls or fewer are left (owner,
 *  2026-12-29: "no need to mention it to the user until it has 5 left"). */
export const QUOTA_WARN = 5;

/** What the guide says about the quota: null (nothing), or the text key and its values. */
export function quotaNotice(q) {
  if (!q || !Number.isFinite(q.left) || q.left > QUOTA_WARN) return null;
  if (q.left > 0) return { key: "quotaLeft", vars: { left: q.left, max: q.max } };
  return { key: "quotaNone", vars: { max: q.max }, nextAt: q.nextAt || null };
}

export const LIMITS = {
  title: 100,
  description: 2000,
  name: 40,
  people: 60,
  spanDays: 366,
  minDays: 2,
  maxDays: 21,
  topWindows: 5,
  extendDays: 3,
  strokeSlots: 600,
};

const DAY_MS = 86400000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days since 1970-01-01 of a "YYYY-MM-DD", or NaN when it is not a real date. */
export function dayNumber(date) {
  const m = DATE_RE.exec(String(date));
  if (!m) return NaN;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return NaN;
  return t / DAY_MS;
}

export function dateOf(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Monday ... 6 = Sunday. */
export function weekday(n) {
  return (new Date(n * DAY_MS).getUTCDay() + 6) % 7;
}

export function addDays(date, k) {
  return dateOf(dayNumber(date) + k);
}

export function todayUTC(now = Date.now()) {
  return dateOf(Math.floor(now / DAY_MS));
}

/** Plain text: no control characters except new lines (description), trimmed. */
export function cleanText(s, max, { multiline = false } = {}) {
  if (typeof s !== "string") return null;
  let t = s.replace(/\r\n?/g, "\n");
  t = multiline ? t.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "") : t.replace(/[\u0000-\u001F\u007F]/g, " ");
  t = t.replace(/[‪-‮⁦-⁩]/g, ""); // no bidi overrides
  t = multiline ? t.replace(/\n{3,}/g, "\n\n").trim() : t.replace(/\s+/g, " ").trim();
  if ([...t].length > max) return null;
  return t;
}

/** Defaults the creator guide starts from, per kind of event (BRIEF D6). */
export function defaultsFor(kind, today = todayUTC()) {
  const start = today;
  const end = addDays(today, 90);
  const base = { title: "", description: "", kind, start, end, weekdays: "1111111", travel: "none", longWeekend: false };
  if (kind === "moment") return { ...base, length: 1, precision: "quarter", parts: "maen" };
  if (kind === "weekend") return { ...base, length: 2, precision: "day", parts: "", weekdays: "0000011", travel: "half" };
  if (kind === "days") return { ...base, length: 3, precision: "day", parts: "", travel: "half" };
  return { ...base, kind: "day", length: 1, precision: "day", parts: "" };
}

/** How long the event lasts, in days (a weekend is 2, a long one 3). */
export function eventLength(s) {
  if (s.kind === "days") return s.length;
  if (s.kind === "weekend") return s.longWeekend ? 3 : 2;
  return 1;
}

/** "Give or take" choices of the guide, in days. */
export const FLEX = { w1: 7, w2: 14, m1: 30, m2: 61 };

/** The flexibility the guide proposes first: tight for a single day, wider for a trip. */
export function defaultFlex(s) {
  if (s.kind === "moment" || s.kind === "day") return "w2";
  if (s.kind === "weekend") return "m1";
  return eventLength(s) >= 7 ? "m2" : "m1";
}

/**
 * Suggested dates to ask people about, from an approximate date and a "give or take" (BRIEF D26):
 * `around` ± flex, stretched by the event's length so a trip that starts on the last suggested day
 * still fits, never before today, at least the event's length plus a week, at most LIMITS.spanDays.
 */
export function suggestRange(s, around, flex, today = todayUTC()) {
  const len = eventLength(s);
  const f = FLEX[flex] ?? FLEX[defaultFlex(s)];
  const t0 = dayNumber(today);
  const a = Math.max(dayNumber(around), t0);
  let start = Math.max(a - f, t0);
  let end = a + f + (len - 1);
  end = Math.max(end, start + len - 1 + 7);
  end = Math.min(end, start + LIMITS.spanDays - 1);
  return { start: dateOf(start), end: dateOf(end) };
}

/**
 * Validates poll settings (creation and edit). Returns { ok: true, value } or { ok: false, error, field }.
 * `prev`: the stored settings when editing (missing fields keep their value).
 */
export function normalizeSettings(input, prev = null) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("body", "not_an_object");
  const src = { ...(prev || {}), ...input };
  const kind = src.kind;
  if (!KINDS.includes(kind)) return fail("kind", "bad_kind");
  const title = cleanText(src.title, LIMITS.title);
  if (!title) return fail("title", title === "" || typeof src.title !== "string" ? "title_required" : "title_too_long");
  const description = cleanText(src.description ?? "", LIMITS.description, { multiline: true });
  if (description === null) return fail("description", "description_too_long");
  const a = dayNumber(src.start);
  const b = dayNumber(src.end);
  if (Number.isNaN(a)) return fail("start", "bad_date");
  if (Number.isNaN(b)) return fail("end", "bad_date");
  if (b < a) return fail("end", "end_before_start");
  if (b - a + 1 > LIMITS.spanDays) return fail("end", "range_too_long");
  const weekdays = src.weekdays ?? "1111111";
  if (typeof weekdays !== "string" || !/^[01]{7}$/.test(weekdays) || weekdays === "0000000") return fail("weekdays", "bad_weekdays");
  const precision = src.precision ?? "day";
  if (!(precision in PRECISIONS)) return fail("precision", "bad_precision");
  let parts = precision === "day" ? "" : String(src.parts ?? PRECISIONS[precision]);
  if (precision !== "day") {
    const all = PRECISIONS[precision];
    if (!parts || [...parts].some((p) => !all.includes(p)) || new Set(parts).size !== parts.length) return fail("parts", "bad_parts");
    parts = [...all].filter((p) => parts.includes(p)).join("");
  }
  let length = 1;
  if (kind === "weekend") length = 2;
  if (kind === "days") {
    length = Number(src.length);
    if (!Number.isInteger(length) || length < LIMITS.minDays || length > LIMITS.maxDays) return fail("length", "bad_length");
  }
  const travel = kind === "moment" ? "none" : src.travel ?? "none";
  if (!TRAVELS.includes(travel)) return fail("travel", "bad_travel");
  const longWeekend = kind === "weekend" ? Boolean(src.longWeekend) : false;
  return { ok: true, value: { title, description, kind, length, precision, parts, start: dateOf(a), end: dateOf(b), weekdays, travel, longWeekend } };
}

function fail(field, error) {
  return { ok: false, field, error };
}

/** The allowed days of a poll, in order. */
export function daysOf(s) {
  const out = [];
  const a = dayNumber(s.start);
  const b = dayNumber(s.end);
  for (let n = a; n <= b; n++) if (s.weekdays[weekday(n)] === "1") out.push(dateOf(n));
  return out;
}

/** The parts of the day of a poll ("" = whole days). */
export function partsOf(s) {
  return s.precision === "day" ? [] : [...s.parts];
}

/** Slot keys of a poll, in order: "2027-03-12" or "2027-03-12:e". */
export function slotsOf(s) {
  const parts = partsOf(s);
  const out = [];
  for (const d of daysOf(s)) {
    if (!parts.length) out.push(d);
    else for (const p of parts) out.push(`${d}:${p}`);
  }
  return out;
}

export function slotKey(date, part) {
  return part ? `${date}:${part}` : date;
}

/** Answers of one person as a string, one character per slot of `slots` ("0" blank ... "4" No). */
export function encodeAnswers(slots, cells) {
  let out = "";
  for (const k of slots) out += String(cells.get(k) || 0);
  return out;
}

export function decodeAnswers(slots, str) {
  const m = new Map();
  for (let i = 0; i < slots.length; i++) {
    const v = str.charCodeAt(i) - 48;
    if (v >= 1 && v <= 4) m.set(slots[i], v);
  }
  return m;
}

/**
 * Slots a quick fill covers: { from, to, weekdays (mask, optional), parts (optional) } inside the poll.
 * Explicit `slots` (a stroke) are kept only when they belong to the poll. Returns null when invalid.
 */
export function expandFill(s, req) {
  const valid = new Set(slotsOf(s));
  if (Array.isArray(req.slots)) {
    if (req.slots.length > LIMITS.strokeSlots) return null;
    const out = [];
    for (const k of req.slots) {
      if (typeof k !== "string") return null;
      if (valid.has(k)) out.push(k);
      else if (!k.includes(":") && s.precision !== "day") {
        // a whole day of a poll with parts: every enabled part of it
        for (const p of partsOf(s)) if (valid.has(`${k}:${p}`)) out.push(`${k}:${p}`);
      }
    }
    return [...new Set(out)];
  }
  if (req.fill && typeof req.fill === "object") {
    const f = req.fill;
    const a = f.from === undefined ? dayNumber(s.start) : dayNumber(f.from);
    const b = f.to === undefined ? dayNumber(s.end) : dayNumber(f.to);
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    const mask = f.weekdays ?? "1111111";
    if (typeof mask !== "string" || !/^[01]{7}$/.test(mask)) return null;
    const parts = f.parts ? String(f.parts) : null;
    const out = [];
    for (const k of slotsOf(s)) {
      const [d, p] = k.split(":");
      const n = dayNumber(d);
      if (n < Math.min(a, b) || n > Math.max(a, b) || mask[weekday(n)] !== "1") continue;
      if (parts && p && !parts.includes(p)) continue;
      out.push(k);
    }
    return out;
  }
  return null;
}

/** True once a person has filled at least one slot (BRIEF D3: their blanks then mean "impossible"). */
export function hasAnswered(person) {
  return person.answers.size > 0;
}

/** Status of an answering person on a slot: a blank is impossible (NO). */
function statusOf(person) {
  return (k) => person.answers.get(k) || NO;
}

/** Status of a person on a day: the worst of its enabled parts (No, then blank, If needed, Maybe, Yes). */
function dayStatus(get, date, parts) {
  if (!parts.length) return get(date);
  let worst = YES;
  let any = false;
  for (const p of parts) {
    const v = get(`${date}:${p}`);
    if (v) any = true;
    if (BADNESS[v] > BADNESS[worst]) worst = v;
  }
  return any ? worst : BLANK;
}

function worse(a, b) {
  return BADNESS[b] > BADNESS[a] ? b : a;
}

/**
 * Per day (and per part when the poll has parts): how many people chose each status, and the score
 * (sum of VALUE / people who answered). For the Everyone calendar.
 * counts[NO] = impossible (left blank or No by someone who answered); counts[BLANK] = has not answered.
 * people: [{ id, name, answers: Map(slot -> status) }]
 */
export function heat(s, people) {
  const out = new Map();
  const answering = people.filter(hasAnswered);
  const n = answering.length;
  const waiting = people.length - n;
  for (const k of slotsOf(s)) {
    const c = [waiting, 0, 0, 0, 0];
    let score = 0;
    for (const p of answering) {
      const v = statusOf(p)(k);
      c[v]++;
      score += VALUE[v];
    }
    out.set(k, { counts: c, score: n ? score / n : 0, people: n });
  }
  return out;
}

/** Candidate windows of a poll: { slots?, days: [dates] } (BRIEF D6, D13). */
export function windowsOf(s) {
  const days = daysOf(s);
  const allowed = new Set(days);
  const out = [];
  if (s.kind === "moment") {
    for (const k of slotsOf(s)) {
      const [d] = k.split(":");
      out.push({ days: [d], slot: k });
    }
    return out;
  }
  if (s.kind === "day") return days.map((d) => ({ days: [d] }));
  if (s.kind === "weekend") {
    for (const d of days) {
      const w = weekday(dayNumber(d));
      const next = addDays(d, 1);
      const ok = w === 5 || (s.longWeekend && (w === 4 || w === 6));
      if (ok && allowed.has(next)) out.push({ days: [d, next] });
    }
    return out;
  }
  // several days: every run of `length` consecutive allowed calendar days
  for (const d of days) {
    const run = [d];
    for (let i = 1; i < s.length; i++) {
      const x = addDays(d, i);
      if (!allowed.has(x)) break;
      run.push(x);
    }
    if (run.length === s.length) out.push({ days: run });
  }
  return out;
}

/** The travel time of a person: their own choice, else the poll's default (BRIEF D6b). */
export function travelOf(s, person) {
  if (s.kind === "moment") return "none";
  return TRAVELS.includes(person.travel) ? person.travel : s.travel;
}

/**
 * How one person who answered stands in a window: { status, value, travelNo }.
 * status: the worst status over the window's days; a blank slot is impossible (NO, BRIEF D3).
 * Travel (BRIEF Q34): whole day → the day before and after count like window days; half a day → the
 * last part of the day before and the first part of the day after when the poll has parts, else the
 * neighbour days at half weight (impossible there only lowers the score). A travel day outside the
 * poll's days is not asked, so it costs nothing.
 */
export function personInWindow(s, win, person, allowed) {
  const parts = partsOf(s);
  const get = statusOf(person);
  let status = YES;
  if (win.slot) status = get(win.slot);
  else for (const d of win.days) status = worse(status, dayStatus(get, d, parts));
  let value = VALUE[status];
  let travelNo = false;
  const travel = travelOf(s, person);
  if (travel !== "none" && !win.slot && status !== NO) {
    const before = addDays(win.days[0], -1);
    const after = addDays(win.days[win.days.length - 1], 1);
    const around = [];
    if (travel === "full" || !parts.length) {
      for (const d of [before, after]) if (allowed.has(d)) around.push(dayStatus(get, d, parts));
    } else {
      if (allowed.has(before)) around.push(get(`${before}:${parts[parts.length - 1]}`));
      if (allowed.has(after)) around.push(get(`${after}:${parts[0]}`));
    }
    const half = travel === "half" && !parts.length;
    for (const v of around) {
      if (half) {
        value = Math.min(value, 0.5 + 0.5 * VALUE[v]);
      } else if (v === NO) {
        travelNo = true;
      } else {
        value = Math.min(value, VALUE[v]);
      }
    }
    if (travelNo) value = 0;
  }
  return { status: travelNo ? NO : status, value, travelNo };
}

/**
 * The recap (BRIEF D13): every window scored over the people who answered, then the best ones that do
 * not overlap. Order: fewest impossible, then highest score, then earliest.
 * Returns { windows: [...top], total, waiting: [names who have not answered] } where each window has
 *   days, slot?, no (impossible), score, counts [_, yes, maybe, ifneeded, impossible], who { status: [names] },
 *   travelNo [names], extend? (several days only, see `extension`).
 */
export function rank(s, everyone, top = LIMITS.topWindows) {
  const people = everyone.filter(hasAnswered);
  const waiting = everyone.filter((p) => !hasAnswered(p)).map((p) => p.name);
  if (!people.length) return { windows: [], total: 0, waiting };
  const allowed = new Set(daysOf(s));
  const scored = [];
  for (const win of windowsOf(s)) {
    const counts = [0, 0, 0, 0, 0];
    const who = { 0: [], 1: [], 2: [], 3: [], 4: [] };
    const travelNo = [];
    let score = 0;
    for (const p of people) {
      const r = personInWindow(s, win, p, allowed);
      counts[r.status]++;
      who[r.status].push(p.name);
      if (r.travelNo) travelNo.push(p.name);
      score += r.value;
    }
    scored.push({ ...win, counts, who, travelNo, no: counts[NO], score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((x, y) => x.no - y.no || y.score - x.score || cmpWin(x, y));
  const picked = [];
  const used = new Set();
  for (const w of scored) {
    if (picked.length >= top) break;
    const keys = w.slot ? [w.slot] : w.days;
    if (keys.some((k) => used.has(k))) continue;
    keys.forEach((k) => used.add(k));
    picked.push(w);
  }
  if (s.kind === "days") for (const w of picked) w.extend = extension(s, w, people, allowed);
  return { windows: picked, total: scored.length, waiting };
}

function cmpWin(x, y) {
  const a = x.slot || x.days[0];
  const b = y.slot || y.days[0];
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * How far a several-days window can stretch (BRIEF D6, Q33). The people (who answered) who can make
 * the core (not impossible) are followed outward, up to 3 allowed days on each side: before[k] / after[k] = how many of
 * them are still free (not No, not blank) on every one of the k first extra days of that side.
 * best: the longest stretch that keeps all of them ({ from, to, length, kept, of }), or null.
 * drop: for each extra day, the names that cannot make it.
 */
export function extension(s, win, people, allowed) {
  const parts = partsOf(s);
  const core = people.filter((p) => {
    const st = personInWindow(s, { days: win.days }, { ...p, travel: "none" }, allowed).status;
    return st !== NO && st !== BLANK;
  });
  const of = core.length;
  const side = (dir) => {
    const days = [];
    let d = dir < 0 ? win.days[0] : win.days[win.days.length - 1];
    for (let i = 0; i < LIMITS.extendDays; i++) {
      d = addDays(d, dir);
      if (!allowed.has(d)) break;
      days.push(d);
    }
    return days;
  };
  const before = side(-1);
  const after = side(1);
  const free = (p, d) => {
    const v = dayStatus((k) => p.answers.get(k) || 0, d, parts);
    return v !== NO && v !== BLANK;
  };
  const keptWith = (bs, as) => core.filter((p) => bs.every((d) => free(p, d)) && as.every((d) => free(p, d))).length;
  const drop = {};
  for (const d of [...before, ...after]) drop[d] = core.filter((p) => !free(p, d)).map((p) => p.name);
  let best = null;
  if (of > 0) {
    for (let i = 0; i <= before.length; i++) {
      for (let j = 0; j <= after.length; j++) {
        if (i + j === 0) continue;
        const bs = before.slice(0, i);
        const as = after.slice(0, j);
        const kept = keptWith(bs, as);
        if (kept !== of) continue;
        const length = win.days.length + i + j;
        if (!best || length > best.length) {
          best = { from: i ? bs[i - 1] : win.days[0], to: j ? as[j - 1] : win.days[win.days.length - 1], length, kept, of };
        }
      }
    }
  }
  return {
    of,
    best,
    before: before.map((d, k) => ({ date: d, kept: keptWith(before.slice(0, k + 1), []) })),
    after: after.map((d, k) => ({ date: d, kept: keptWith([], after.slice(0, k + 1)) })),
    drop,
  };
}

/** Expiry of a poll (BRIEF D10): 60 days after its last saved change; warned 14 days before. */
export const EXPIRY_DAYS = 60;
export const WARN_DAYS = 14;
export function expiryOf(updatedAtMs) {
  return updatedAtMs + EXPIRY_DAYS * DAY_MS;
}
