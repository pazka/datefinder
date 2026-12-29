/**
 * datefinder front-end: home, creator guide, poll page (fill with the brush, everyone, table, recap).
 * Plain DOM, no framework. User text is only ever set with textContent (never as HTML).
 * BRIEF.md has the decisions (D-numbers below).
 */

import { api, ApiError, watch } from "./api.js";
import { DICT, detectLang, getLang, longDate, monthTitle, setLang, shortDate, t, dateFromMs } from "./i18n.js";
import {
  BLANK, IFNEEDED, LIMITS, MAYBE, NO, YES, KINDS, PRECISIONS, TRAVELS, WARN_DAYS,
  addDays, dayNumber, daysOf, decodeAnswers, defaultsFor, expandFill, hasAnswered, heat, normalizeSettings, partsOf, rank,
  slotKey, slotsOf, weekday, FLEX, defaultFlex, suggestRange, quotaNotice,
} from "./model.js";

const root = document.getElementById("app");
const toastEl = document.getElementById("toast");

/* ---------- small helpers ---------- */

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** replaceChildren that skips null / false (they would show as the text "null"). */
function put(parent, ...kids) {
  parent.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
}

const local = {
  get(k, fallback = null) {
    try {
      const v = localStorage.getItem(`df.${k}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(k, v) {
    try {
      if (v === null) localStorage.removeItem(`df.${k}`);
      else localStorage.setItem(`df.${k}`, JSON.stringify(v));
    } catch { /* private mode: nothing kept */ }
  },
};

/** Today on this device (the visual harness may pin it with localStorage df.today). */
function today() {
  const pinned = local.get("today");
  if (typeof pinned === "string" && !Number.isNaN(dayNumber(pinned))) return pinned;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function nowMs() {
  const pinned = local.get("today");
  return typeof pinned === "string" ? Date.parse(`${pinned}T12:00:00Z`) : Date.now();
}

// In the day sheet, a name's longest word that is wider than its column is set smaller (down to 10 px) so it
// stays whole: a browser without a hyphenation dictionary for the page's language breaks it anywhere, and
// can leave one letter alone on the next line (#95). Measured with the page's own font, whatever it is.
let measure;
const FIT_FLOOR_PX = 10;
function fitNames(scope) {
  // the people's names and the moment names ("Afternoon" in a wide font, #95)
  for (const el of scope.querySelectorAll(".day-grid tbody th, .day-grid .moment-name")) {
    el.style.fontSize = "";
    // a script written without spaces (Chinese, Japanese, Korean) may break between any 2 characters: none of it is a word to keep whole (#112)
    const word = el.textContent.split(/[\s-]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u).reduce((a, w) => (w.length > a.length ? w : a), "");
    if (word.length < 6) continue;
    const cell = el.closest("th");
    const box = getComputedStyle(cell);
    const room = cell.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
    const cs = getComputedStyle(el);
    const size = parseFloat(cs.fontSize);
    measure ||= document.createElement("canvas").getContext("2d");
    measure.font = `${cs.fontWeight} ${size}px ${cs.fontFamily}`;
    const wide = measure.measureText(word).width;
    // down to 10 px; a word too wide even at 10 px keeps the column's size and wraps: smaller would gain nothing (#112)
    if (wide > room && room > 0 && (wide * FIT_FLOOR_PX) / size <= room) el.style.fontSize = `${Math.max(FIT_FLOOR_PX, Math.floor((size * room * 10) / wide) / 10)}px`;
  }
}
addEventListener("resize", () => fitNames(document));

let toastTimer;
function toast(msg, ms = 2600) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), ms);
}

function errorText(e) {
  const code = e instanceof ApiError ? e.code : "other";
  return DICT.en[`error_${code}`] ? t(`error_${code}`) : t("error_other");
}

function rememberPoll(id, title) {
  const list = (local.get("polls", []) || []).filter((p) => p && p.id !== id);
  list.unshift({ id, title, seen: Date.now() });
  local.set("polls", list.slice(0, 30));
}

// Blank = impossible (BRIEF D3, owner 2026-12-21): there is no "No" brush any more. NO is how the
// model reports an impossible slot of someone who answered; BLANK names the people who have not answered.
const STATUS_NAMES = { [YES]: "status1", [MAYBE]: "status2", [IFNEEDED]: "status3", [NO]: "impossible", [BLANK]: "waiting" };
const BRUSHES = [YES, MAYBE, IFNEEDED, BLANK];
const brushName = (st) => (st === BLANK ? t("eraser") : t(STATUS_NAMES[st]));
/** How a saved answer is drawn: an old "No" (saved before 2026-12-21) looks like a blank, as it means the same. */
const shown = (v) => (v === NO ? BLANK : v || BLANK);

/** "the afternoon and the evening" */
function partsPhrase(parts) {
  const words = parts.map((p) => t(`partPhrase_${p}`));
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${t("and")} ${words[words.length - 1]}`;
}
/** Where a part is drawn in a day's disc: "top band", "bottom band", "band 2". */
function bandPos(parts, p) {
  const i = parts.indexOf(p);
  return i === 0 ? t("bandTop") : i === parts.length - 1 ? t("bandBottom") : t("bandN", { n: i + 1 });
}
/** A small disc split in bands, `lit` coloured (all of them when null). */
function miniDisc(parts, lit) {
  return h("span", { class: "mini", "aria-hidden": "true" },
    parts.map((p) => h("i", { class: lit === null || lit === p ? "s1" : "s0 dim" })));
}

/* ---------- language + header ---------- */

setLang(detectLang(local.get("lang"), navigator.languages || [navigator.language]));
document.documentElement.lang = getLang();

function langButton() {
  return h("button", {
    class: "lang",
    type: "button",
    text: t("language"),
    "aria-label": t("language"),
    onclick: () => {
      setLang(getLang() === "en" ? "fr" : "en");
      local.set("lang", getLang());
      document.documentElement.lang = getLang();
      route();
    },
  });
}

/** The top bar: the brand, then the page's rarely used tools (a poll's link and settings) and the language. */
function brandBar(...tools) {
  return h("div", { class: "brandbar" },
    h("a", { class: "brand", href: "/", "data-link": "", "aria-label": "datefinder" }, h("span", { class: "logo", "aria-hidden": "true" }), h("span", { class: "brand-name", text: "datefinder" })),
    h("div", { class: "head-tools" }, tools, langButton()));
}

/* ---------- router ---------- */

let cleanup = () => {};
/** The answers on their way, per "<poll>.<person>": shared by the pages of this tab, so the page that
 *  replaces one with a send in flight compares its paints with what is being sent (BRIEF D11). */
const flights = new Map();

function navigate(path) {
  history.pushState(null, "", path);
  route();
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.getAttribute("href"));
});
window.addEventListener("popstate", () => route());

function route() {
  cleanup();
  cleanup = () => {};
  const path = location.pathname;
  const m = /^\/p\/([A-Za-z0-9_-]{22})$/.exec(path);
  put(root);
  document.documentElement.dataset.view = m ? "poll" : path === "/new" ? "new" : "home";
  if (m) return pollPage(m[1]);
  if (path === "/new") return newPage();
  return homePage();
}

/* ---------- home ---------- */

function homePage() {
  document.title = "datefinder";
  const polls = (local.get("polls", []) || []).filter((p) => p && /^[A-Za-z0-9_-]{22}$/.test(p.id));
  root.append(
    h("header", { class: "band band-hero" },
      brandBar(),
      h("h1", { class: "hero-title", text: t("tagline") }),
      h("ol", { class: "how" }, h("li", { text: t("homeHow1") }), h("li", { text: t("homeHow2") }), h("li", { text: t("homeHow3") })),
      h("a", { class: "cta", href: "/new", "data-link": "", text: t("create") })),
    h("section", { class: "band band-legend" }, legend()),
    h("main", { class: "page" },
      h("h2", { class: "section-title", text: t("yourPolls") }),
      polls.length
        ? h("ul", { class: "poll-list" }, polls.map((p) =>
          h("li", {},
            h("a", { href: `/p/${p.id}`, "data-link": "", text: p.title || "…" }),
            h("button", {
              type: "button", class: "forget", "aria-label": t("forget"), title: t("forget"), text: "×",
              onclick: () => {
                local.set("polls", polls.filter((x) => x.id !== p.id));
                route();
              },
            }))))
        : h("p", { class: "muted", text: t("noPollsYet") }),
      h("p", { class: "fineprint", text: t("homeWarn") })),
  );
  document.documentElement.dataset.state = "ready";
}

function legend() {
  return h("ul", { class: "legend" },
    BRUSHES.map((s) =>
      h("li", {}, h("span", { class: `dot s${s}`, "aria-hidden": "true" }), s === BLANK ? t("blankMeans") : t(STATUS_NAMES[s]))));
}

/* ---------- creator guide (BRIEF D6) ---------- */

function weekdayChips(value, onChange) {
  const initials = t("weekdayInitials");
  return h("div", { class: "chips weekdays", role: "group", "aria-label": t("onlyDays") },
    [...initials].map((ch, i) =>
      h("button", {
        type: "button",
        class: `chip ${value[i] === "1" ? "on" : ""}`,
        "aria-pressed": value[i] === "1" ? "true" : "false",
        text: ch,
        onclick: () => {
          const v = [...value];
          v[i] = v[i] === "1" ? "0" : "1";
          onChange(v.join(""));
        },
      })));
}

function choice(options, value, onChange, cls = "") {
  return h("div", { class: `choices ${cls}`, role: "radiogroup" },
    options.map(([v, label, help]) =>
      h("button", {
        type: "button",
        role: "radio",
        class: `choice ${v === value ? "on" : ""}`,
        "aria-checked": v === value ? "true" : "false",
        dataset: { value: String(v) },
        onclick: () => onChange(v),
      }, h("strong", { text: label }), help ? h("span", { text: help }) : null)));
}

function partToggles(s, onChange) {
  const all = PRECISIONS[s.precision];
  return h("div", { class: "chips parts" },
    [...all].map((p) =>
      h("button", {
        type: "button",
        class: `chip wide ${s.parts.includes(p) ? "on" : ""}`,
        "aria-pressed": s.parts.includes(p) ? "true" : "false",
        text: t(`part_${p}`),
        onclick: () => {
          const next = s.parts.includes(p) ? s.parts.replace(p, "") : s.parts + p;
          onChange([...all].filter((x) => next.includes(x)).join(""));
        },
      })));
}

/** FROM / TO and the quick ranges. */
function rangeFields(s, set) {
  const range = (months) => {
    const start = s.start < today() ? today() : s.start;
    set({ start, end: addDays(start, Math.round(months * 30.4)) });
  };
  return [
    h("div", { class: "row2" },
      h("label", { class: "field" }, h("span", { text: t("from") }),
        h("input", { type: "date", name: "start", value: s.start, onchange: (e) => set({ start: e.target.value }) })),
      h("label", { class: "field" }, h("span", { text: t("to") }),
        h("input", { type: "date", name: "end", value: s.end, onchange: (e) => set({ end: e.target.value }) }))),
    h("div", { class: "chips quick" },
      [[1, "in1m"], [3, "in3m"], [6, "in6m"], [12, "in12m"]].map(([m, k]) =>
        h("button", { type: "button", class: "chip wide", text: t(k), onclick: () => range(m === 12 ? 11.95 : m) }))),
  ];
}

/** How long the event lasts: days for "several days", the long-weekend switch for a weekend. */
function lengthFields(s, set) {
  return [
    s.kind === "days"
      ? h("div", { class: "field" }, h("span", { text: t("minDays") }),
        h("div", { class: "stepper" },
          h("button", { type: "button", text: "−", "aria-label": "-1", onclick: () => set({ length: Math.max(LIMITS.minDays, s.length - 1) }) }),
          h("output", { name: "length", text: String(s.length) }),
          h("button", { type: "button", text: "+", "aria-label": "+1", onclick: () => set({ length: Math.min(LIMITS.maxDays, s.length + 1) }) })),
        h("small", { text: t("minDaysHelp") }))
      : null,
    s.kind === "weekend"
      ? h("label", { class: "check" },
        h("input", { type: "checkbox", name: "longWeekend", checked: s.longWeekend, onchange: (e) => set({ longWeekend: e.target.checked }) }),
        h("span", { text: t("longWeekend") }))
      : null,
  ];
}

/** Weekdays and precision. */
function slotFields(s, set) {
  return [
    h("div", { class: "field" }, h("span", { text: t("onlyDays") }), weekdayChips(s.weekdays, (weekdays) => set({ weekdays }))),
    s.kind === "moment"
      ? h("div", { class: "field" }, h("span", { text: t("partsWanted") }), partToggles(s, (parts) => set({ parts })))
      : h("div", { class: "field" }, h("span", { text: t("precision") }),
        choice(["day", "half", "quarter"].map((p) => [p, t(`precision_${p}`)]), s.precision,
          (precision) => set({ precision, parts: PRECISIONS[precision] }), "compact"),
        s.precision !== "day" ? partToggles(s, (parts) => set({ parts })) : null),
  ];
}

/** The fields of "when" in the edit form (the guide suggests the dates instead, see roughlyFields). */
function whenFields(s, set) {
  return [rangeFields(s, set), lengthFields(s, set), slotFields(s, set)];
}

/**
 * Guide: "roughly when?" (BRIEF D26). Any time soon, or around a date give or take; the dates people
 * answer are suggested from that and the event's length, and can still be set by hand.
 */
function roughlyFields(g, s, setW, setRange) {
  const w = g.when;
  return [
    h("div", { class: "field" }, h("span", { text: t("roughly") }),
      choice([["any", t("anySoon")], ["around", t("aroundDate")]], w.mode, (mode) => setW({ mode, custom: false }), "compact")),
    w.mode === "around"
      ? h("div", { class: "around" },
        h("label", { class: "field" }, h("span", { text: t("around") }),
          h("input", { type: "date", name: "around", value: w.around, min: today(), onchange: (e) => e.target.value && setW({ around: e.target.value, custom: false }) })),
        h("div", { class: "field" }, h("span", { text: t("giveOrTake") }),
          h("div", { class: "chips flex" }, Object.keys(FLEX).map((f) =>
            h("button", {
              type: "button", class: `chip ${(w.flex || defaultFlex(s)) === f ? "on" : ""}`, dataset: { flex: f },
              "aria-pressed": (w.flex || defaultFlex(s)) === f ? "true" : "false", text: t(`flex_${f}`),
              onclick: () => setW({ flex: f, custom: false }),
            })))))
      : null,
    h("div", { class: "suggest band-suggest" },
      h("p", { text: t(w.custom ? "datesSet" : "datesSuggested", { from: longDate(s.start), to: longDate(s.end) }) }),
      h("div", { class: "links" },
        h("button", { type: "button", class: "link", id: "change-dates", "aria-expanded": w.open ? "true" : "false", text: t(w.open ? "hideDates" : "changeDates"), onclick: () => setW({ open: !w.open }) }),
        w.custom ? h("button", { type: "button", class: "link", id: "use-suggestion", text: t("useSuggestion"), onclick: () => setW({ custom: false }) }) : null)),
    w.open ? rangeFields(s, setRange) : null,
  ];
}

function travelChoice(s, set) {
  return [
    choice(TRAVELS.map((v) => [v, t(`travel_${v}`)]), s.travel, (travel) => set({ travel })),
    h("p", { class: "muted", text: t("travelHelp") }),
  ];
}

function aboutFields(s, set, errors) {
  return [
    h("label", { class: "field" }, h("span", { text: t("title") }),
      h("input", { name: "title", maxlength: String(LIMITS.title), value: s.title, placeholder: t("titlePh"), oninput: (e) => (s.title = e.target.value) })),
    errors.title ? h("p", { class: "error", text: errors.title }) : null,
    h("label", { class: "field" }, h("span", { text: t("description") }),
      h("textarea", { name: "description", rows: "4", maxlength: String(LIMITS.description), placeholder: t("descriptionPh"), oninput: (e) => (s.description = e.target.value) }, s.description)),
    errors.description ? h("p", { class: "error", text: errors.description }) : null,
  ];
}

function newPage() {
  document.title = `${t("create")} · datefinder`;
  const g = {
    step: 0, s: defaultsFor("day", today()), errors: {}, quota: null, busy: false,
    // D26: the dates are suggested from "roughly when" + the event's length until set by hand
    when: { mode: "any", around: addDays(today(), 30), flex: null, custom: false, open: false },
  };
  const suggest = () => {
    if (g.when.custom) return;
    const r = g.when.mode === "around"
      ? suggestRange(g.s, g.when.around, g.when.flex || defaultFlex(g.s), today())
      : { start: today(), end: defaultsFor(g.s.kind, today()).end };
    Object.assign(g.s, r);
  };
  const steps = () => (g.s.kind === "moment" ? ["kind", "when", "about"] : ["kind", "when", "travel", "about"]);
  api.quota().then((q) => { g.quota = q; render(); }).catch(() => {});

  const set = (patch) => {
    Object.assign(g.s, patch);
    suggest();
    g.errors = {};
    render();
  };
  const setW = (patch) => {
    Object.assign(g.when, patch);
    suggest();
    g.errors = {};
    render();
  };
  // FROM / TO typed by hand: no more suggestion until "use the suggestion"
  const setRange = (patch) => {
    Object.assign(g.s, patch);
    g.when.custom = true;
    g.errors = {};
    render();
  };

  async function submit() {
    const v = normalizeSettings(g.s);
    if (!v.ok) {
      g.errors = { [v.field === "title" || v.field === "description" ? v.field : "when"]: t(`error_${v.error}`) };
      if (!["title", "description"].includes(v.field)) { g.step = 1; g.when.open = true; }
      return render();
    }
    g.busy = true;
    render();
    try {
      const { id } = await api.create(v.value);
      rememberPoll(id, v.value.title);
      local.set(`fresh.${id}`, true);
      navigate(`/p/${id}`);
    } catch (e) {
      g.busy = false;
      g.errors = { [e.field || "about"]: errorText(e) };
      render();
    }
  }

  function render() {
    const list = steps();
    const step = list[Math.min(g.step, list.length - 1)];
    let body;
    if (step === "kind") {
      body = [
        h("h2", { class: "step-title", text: t("stepKind") }),
        h("div", { class: "kinds" }, KINDS.map((k) =>
          h("button", {
            type: "button",
            class: `kind kind-${k} ${g.s.kind === k ? "on" : ""}`,
            dataset: { kind: k },
            onclick: () => {
              const keep = { title: g.s.title, description: g.s.description };
              g.s = { ...defaultsFor(k, today()), ...keep };
              suggest();
              g.step = 1;
              render();
            },
          }, h("strong", { text: t(`kind_${k}`) }), h("span", { text: t(`kind_${k}_help`) })))),
      ];
    } else if (step === "when") {
      body = [
        h("h2", { class: "step-title", text: t("stepWhen") }),
        lengthFields(g.s, set),
        roughlyFields(g, g.s, setW, setRange),
        g.errors.when ? h("p", { class: "error", text: g.errors.when }) : null,
        slotFields(g.s, set),
      ];
    } else if (step === "travel") {
      body = [h("h2", { class: "step-title", text: t("stepTravel") }), travelChoice(g.s, set)];
    } else {
      const q = g.quota;
      const qn = quotaNotice(q);
      body = [
        h("h2", { class: "step-title", text: t("stepAbout") }),
        aboutFields(g.s, set, g.errors),
        g.errors.about ? h("p", { class: "error", text: g.errors.about }) : null,
        // nothing is said about the quota until QUOTA_WARN polls or fewer are left (owner, 2026-12-29)
        qn ? h("p", { class: `quota ${q.left ? "" : "none"}`, text: qn.key === "quotaLeft" ? t(qn.key, qn.vars) : t(qn.key, { ...qn.vars, date: longDate(dateFromMs(qn.nextAt || Date.now())) }) }) : null,
        h("p", { class: "warnline", text: t("deleteWarn") }),
      ];
    }
    const last = g.step >= list.length - 1;
    put(root, 
      h("header", { class: "band band-hero small" }, brandBar(),
        h("h1", { class: "hero-title", text: t("create") }),
        h("ol", { class: "progress" }, list.map((x, i) => h("li", { class: i <= g.step ? "on" : "", "aria-current": i === g.step ? "step" : null })))),
      h("main", { class: "page guide", dataset: { step } },
        body,
        h("div", { class: "actions" },
          g.step > 0 ? h("button", { type: "button", class: "btn ghost", text: t("back"), onclick: () => { g.step--; render(); } }) : null,
          step === "kind" ? null
            : last
              ? h("button", { type: "button", class: "btn primary", id: "create", disabled: g.busy || (q0(g) && !g.quota.left), text: t("createIt"), onclick: submit })
              : h("button", { type: "button", class: "btn primary", id: "next", text: t("next"), onclick: () => { g.step++; render(); } }))),
    );
    document.documentElement.dataset.state = "ready";
  }
  const q0 = (x) => Boolean(x.quota);
  render();
}

/* ---------- poll page ---------- */

const HEAT_STOPS = [[0, [225, 29, 72]], [0.3, [249, 115, 22]], [0.6, [253, 176, 34]], [1, [18, 183, 106]]];
function heatColor(score) {
  for (let i = 1; i < HEAT_STOPS.length; i++) {
    const [b, cb] = HEAT_STOPS[i];
    const [a, ca] = HEAT_STOPS[i - 1];
    if (score <= b) {
      const k = (score - a) / (b - a);
      return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * k)).join(",")})`;
    }
  }
  return "rgb(18,183,106)";
}

function windowLabel(s, w) {
  if (w.slot) {
    const [d, p] = w.slot.split(":");
    return `${shortDate(d)} · ${t(`part_${p}`)}`;
  }
  if (w.days.length === 1) return shortDate(w.days[0]);
  return `${shortDate(w.days[0])} → ${shortDate(w.days[w.days.length - 1])}`;
}

function pollPage(id) {
  const P = {
    id, data: null, s: null, slots: [], people: [], me: local.get(`me.${id}`), tab: "me", brush: YES,
    part: null, draft: new Map(), draftFor: undefined, sending: false, sent: false, inflight: 0, pending: false, gesture: null, anchor: null, sheet: null,
    heard: 0, pressing: false, left: false, stale: false,
    renaming: false, editing: false, version: 0, notFound: false, editErrors: {},
  };
  let stop = () => {};
  // once the page is left (another page is drawn), an answer that comes late draws nothing
  // a send of this tab for the person shown here, from a page left since or while another person was
  // picked (BRIEF D11): what it delivered is shown at once (live updates may be off) and leaves the
  // draft if it still holds it; once it is over, Send is back. A page still loading leaves the draft
  // alone: it reads it from the browser, where that send kept it up to date.
  const sendDone = (e) => {
    if (P.left || e.detail.key !== `${P.id}.${P.me}`) return;
    const me = mePerson();
    if (P.data && P.draftFor === P.me && me) {
      for (const [k, status] of e.detail.delivered) {
        if (status === BLANK) me.answers.delete(k);
        else me.answers.set(k, status);
        if (P.draft.get(k) === status) P.draft.delete(k);
      }
      if (e.detail.delivered.length) saveDraft();
    } else if (!P.data && e.detail.delivered.length) {
      // still loading: the poll on its way may have been read before this send landed
      P.stale = true;
    }
    // a send of a page that was left failed: said here, on the page that shows its draft, and nowhere else
    if (e.detail.failed) toast(t("saveFailed", { why: errorText(e.detail.failed) }), 4000);
    if (!P.gesture) render();
  };
  addEventListener("df-sent", sendDone);
  // a travel time, a name, the settings or a removal written by a page of this poll that was left (the
  // language button rebuilds the page) failed: said here, since this page shows the same poll
  const writeFailed = (e) => {
    if (!P.left && e.detail.poll === P.id) toast(t("saveFailed", { why: errorText(e.detail.error) }), 4000);
  };
  addEventListener("df-failed", writeFailed);
  cleanup = () => {
    P.left = true;
    removeEventListener("df-sent", sendDone);
    removeEventListener("df-failed", writeFailed);
    stop();
  };

  function apply(view) {
    P.data = view;
    P.s = view.settings;
    P.version = Math.max(P.version, view.version);
    P.slots = slotsOf(P.s);
    P.people = view.people.map((p) => ({ id: p.id, name: p.name, travel: p.travel, answers: decodeAnswers(P.slots, p.answers) }));
    const parts = partsOf(P.s);
    if (P.part && (parts.length < 2 || !parts.includes(P.part))) P.part = null; // the poll's moments changed
    if (P.me !== null && !P.people.some((p) => p.id === P.me)) setMe(null);
    else if (P.draftFor !== P.me) loadDraft();
    else if (pruneDraft()) saveDraft();
    rememberPoll(P.id, P.s.title);
    document.title = `${P.s.title} · datefinder`;
  }

  function setMe(pid) {
    P.me = pid;
    P.anchor = null;
    P.sent = false;
    local.set(`me.${P.id}`, pid);
    loadDraft();
  }

  const mePerson = () => P.people.find((p) => p.id === P.me) || null;
  /** A send is on its way: this page's, or one of a page of this poll and person that was left. */
  const sendingNow = () => P.sending || flights.has(`${P.id}.${P.me}`);

  /* ---- my draft: what I painted and have not sent yet (owner, 2026-12-21) ----
     Painting only changes the draft. It is kept in this browser (per poll and person), so leaving
     the page keeps it; "Validate" sends it, "Cancel" drops it. Everyone else's answers, the recap
     and the other tabs show what was sent. */

  const draftKey = () => `draft.${P.id}.${P.me}`;
  /** What the server has, or is being sent, for me on slot `k`: a paint during a send compares
   *  with what is on its way, so painting a day back to its old status is still a change. */
  /** What the server has for me on slot `k`. */
  const sentStatus = (k) => mePerson()?.answers.get(k) || BLANK;
  /** Slot `k` of mine is on its way to the server (a send of this tab, from this page or one left). */
  const inFlight = (k) => !!flights.get(`${P.id}.${P.me}`)?.has(k);
  const myStatus = (k) => (P.draft.has(k) ? P.draft.get(k) : sentStatus(k));
  /** The number of days my draft changes. */
  const draftDays = () => new Set([...P.draft.keys()].map((k) => k.split(":")[0])).size;

  // A day stays in my draft (and in the browser) until the server has taken it: while it is on its
  // way, whatever is painted on it is kept as it is, so a send that fails or never ends loses nothing.
  function setDraft(k, status) {
    if (!inFlight(k) && shown(status) === shown(sentStatus(k))) P.draft.delete(k); // back to what was sent (an old No is blank)
    else P.draft.set(k, status);
  }

  /** Drops draft entries the poll no longer has, or that the server already holds. True if any. */
  function pruneDraft() {
    const valid = new Set(P.slots);
    let changed = false;
    for (const [k, v] of P.draft) {
      if (!valid.has(k) || (!inFlight(k) && shown(v) === shown(sentStatus(k)))) {
        P.draft.delete(k);
        changed = true;
      }
    }
    return changed;
  }

  function saveDraft() {
    if (P.me !== null) local.set(draftKey(), P.draft.size ? [...P.draft] : null);
  }

  function loadDraft() {
    P.draftFor = P.me;
    const saved = P.me === null ? null : local.get(draftKey(), null);
    P.draft = new Map((Array.isArray(saved) ? saved : [])
      .filter((e) => Array.isArray(e) && typeof e[0] === "string" && BRUSHES.includes(e[1])));
    if (pruneDraft()) saveDraft();
  }

  // The page is rebuilt on a reload: never while a finger or the mouse is down (the tap would lose
  // its button), during a stroke or while a save is on its way.
  const busy = () => P.gesture || P.inflight || P.pressing;

  async function load(first = false) {
    if (P.left) return;
    if (!first && busy()) {
      P.pending = true;
      return;
    }
    try {
      const view = await api.get(P.id);
      if (P.left) return; // left while it loaded: nothing of this poll shows on the next page
      if (!first && busy()) {
        P.pending = true;
        return;
      }
      apply(view);
      render();
      if (first && P.stale) {
        // a send of a page left landed while this poll was on its way: read it again so the day shows as sent
        P.stale = false;
        P.pending = true;
        settle();
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        P.notFound = true;
        render();
      } else if (first) {
        P.notFound = true;
        render();
      } else if (!P.left) toast(t("offline"));
    }
  }

  function settle() {
    if (!busy() && P.pending) {
      P.pending = false;
      load();
    }
  }

  /* ---- writes ---- */

  /** A write of this page. `relay`: if the page was left meanwhile, its failure is said on the page now open
   *  on the same poll, if any (a paint send passes false: its failure goes to the page of its draft). */
  async function send(fn, relay = true) {
    P.inflight++;
    try {
      const r = await fn();
      if (r && typeof r.version === "number") {
        if (r.version > P.version + 1) P.pending = true; // someone else changed it meanwhile
        P.version = Math.max(P.version, r.version);
      }
      return r;
    } catch (e) {
      if (!P.left) toast(t("saveFailed", { why: errorText(e) }), 4000);
      else if (relay) dispatchEvent(new CustomEvent("df-failed", { detail: { poll: P.id, error: e } })); // never on another poll
      P.pending = true;
      throw e;
    } finally {
      P.inflight--;
      // a change heard while saving is ours unless it is newer than what the server answered us
      if (!P.inflight && P.heard) {
        if (P.heard > P.version) P.pending = true;
        P.heard = 0;
      }
      settle();
    }
  }

  /** Paints `slots` with `status` in my draft. */
  function paintSlots(slots, status) {
    if (!mePerson() || !slots.length) return;
    for (const k of slots) setDraft(k, status);
    P.sent = false;
    saveDraft();
    render();
  }

  /** Sends my draft, then drops it. On a failure what was not saved stays in the draft. */
  async function validate() {
    const me = mePerson();
    if (!me || !P.draft.size || sendingNow()) return; // one send at a time for a person, in the whole tab
    P.sending = true;
    P.inflight++; // no reload between the requests
    const key = `${P.id}.${me.id}`;
    const flight = new Map(P.draft);
    flights.set(key, flight);
    render();
    // the draft this send belongs to is in this page only while the page is open and the person picked;
    // otherwise it is in the browser, and maybe in another page of this tab
    const mine = () => !P.left && P.me === me.id;
    let failed = null;
    const byStatus = new Map();
    for (const [k, v] of flight) {
      if (!byStatus.has(v)) byStatus.set(v, []);
      byStatus.get(v).push(k);
    }
    try {
      for (const [status, list] of byStatus) {
        for (let i = 0; i < list.length; i += LIMITS.strokeSlots) {
          const chunk = list.slice(i, i + LIMITS.strokeSlots);
          await send(() => api.paint(P.id, me.id, { status, slots: chunk }), false);
          // what was sent is now on the server: it leaves the draft, unless painted again meanwhile
          for (const k of chunk) {
            if (status === BLANK) me.answers.delete(k);
            else me.answers.set(k, status);
            flight.delete(k);
          }
          if (mine()) {
            for (const k of chunk) if (P.draft.get(k) === status) P.draft.delete(k);
            saveDraft();
          } else delivered(key, chunk.map((k) => [k, status]));
        }
      }
      if (mine()) {
        P.sent = !P.draft.size;
        toast(t("sentToast"));
      }
    } catch (e) {
      // the toast says why (this page's, or the page that shows this draft now); what was not
      // delivered is still in the draft
      failed = e;
    }
    flights.delete(key);
    if (!mine()) dispatchEvent(new CustomEvent("df-sent", { detail: { key, delivered: [], done: true, failed: P.left ? failed : null } }));
    P.sending = false;
    P.inflight--;
    if (P.left) return;
    if (P.me !== null && pruneDraft()) saveDraft();
    // a change heard while sending is ours unless it is newer than what the server answered us
    if (P.heard > P.version) P.pending = true;
    P.heard = 0;
    render();
    settle();
  }

  /** What a send delivered for a draft not shown by this page: it leaves the browser's copy if that
   *  still holds it, and the page that shows that draft now hears of it. */
  function delivered(key, entries) {
    const stored = local.get(`draft.${key}`, null);
    const kept = new Map((Array.isArray(stored) ? stored : [])
      .filter((e) => Array.isArray(e) && typeof e[0] === "string" && BRUSHES.includes(e[1])));
    for (const [k, status] of entries) if (kept.get(k) === status) kept.delete(k);
    local.set(`draft.${key}`, kept.size ? [...kept] : null);
    dispatchEvent(new CustomEvent("df-sent", { detail: { key, delivered: entries, done: false } }));
  }

  function discard() {
    P.draft.clear();
    P.sent = false;
    saveDraft();
    render();
  }

  /* ---- gestures on the calendar (BRIEF D11) ---- */

  /** The slots a touch on a day paints: the chosen moment, else every moment of the day. */
  function slotsForCell(cell) {
    const d = cell.dataset.date;
    const parts = partsOf(P.s);
    if (!parts.length) return [d];
    if (P.part) return [slotKey(d, P.part)];
    return parts.map((p) => slotKey(d, p));
  }

  function bandClass(date, p) {
    return `band-part s${shown(myStatus(slotKey(date, p)))} ${P.part && P.part !== p ? "dim" : ""}`;
  }

  function paintCellLocal(g, cell) {
    for (const k of slotsForCell(cell)) {
      if (g.slots.has(k)) continue;
      g.slots.add(k);
      if (!g.before.has(k)) g.before.set(k, P.draft.has(k) ? P.draft.get(k) : undefined);
      setDraft(k, P.brush);
    }
    paintCellView(cell);
    g.last = cell;
  }

  function paintCellView(cell) {
    const d = cell.dataset.date;
    const parts = partsOf(P.s);
    if (!parts.length) {
      cell.querySelector(".disc").className = `disc s${shown(myStatus(d))}`;
    } else {
      cell.querySelectorAll(".band-part").forEach((b) => (b.className = bandClass(d, b.dataset.part)));
    }
  }

  function commitGesture(g) {
    P.gesture = null;
    if (!g.slots.size) return settle();
    P.sent = false;
    saveDraft();
    if (g.last) P.anchor = { date: g.last.dataset.date };
    render();
    settle();
  }

  function periodPaint(fromDate, toDate) {
    const fill = { from: fromDate, to: toDate };
    if (P.part) fill.parts = P.part;
    P.anchor = { date: toDate };
    paintSlots(expandFill(P.s, { fill }) || [], P.brush);
  }

  function attachGestures(grid) {
    grid.addEventListener("pointerdown", (e) => {
      const cell = e.target.closest(".day.on");
      if (!cell || !mePerson() || e.button > 0) return;
      const mouse = e.pointerType === "mouse";
      const g = {
        id: e.pointerId, mouse, x: e.clientX, y: e.clientY, cell,
        started: false, done: false, slots: new Set(), before: new Map(), last: null, timer: null,
      };
      P.gesture = g;
      if (mouse) {
        e.preventDefault();
        g.started = true;
        paintCellLocal(g, cell);
      }
      // long-press: paints the whole period from the previous day touched (BRIEF D11)
      g.timer = setTimeout(() => {
        if (g.moved || !P.anchor || P.anchor.date === cell.dataset.date) return;
        if (g.slots.size) {
          // a mouse press painted the cell already: undo that before painting the period
          for (const [k, v] of g.before) v === undefined ? P.draft.delete(k) : P.draft.set(k, v);
          g.slots.clear();
          g.before.clear();
        }
        g.done = true;
        P.gesture = null;
        navigator.vibrate?.(15);
        periodPaint(P.anchor.date, cell.dataset.date);
      }, 450);
    });
    grid.addEventListener("pointermove", (e) => {
      const g = P.gesture;
      if (!g || e.pointerId !== g.id || g.done) return;
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
        g.moved = true;
        clearTimeout(g.timer);
      }
      if (!g.started) {
        // touch: a horizontal drag paints, a vertical one scrolls the page
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          g.started = true;
          paintCellLocal(g, g.cell);
        } else return;
      }
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest(".day.on");
      if (el) paintCellLocal(g, el);
    });
    const end = (e, cancelled) => {
      const g = P.gesture;
      if (!g || e.pointerId !== g.id) return;
      clearTimeout(g.timer);
      if (g.done) return;
      if (!g.started) {
        if (cancelled) {
          P.gesture = null;
          return settle();
        }
        paintCellLocal(g, g.cell); // a tap
      }
      commitGesture(g);
    };
    grid.addEventListener("pointerup", (e) => end(e, false));
    grid.addEventListener("pointercancel", (e) => end(e, true));
    grid.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /* ---- sheets ---- */

  function openSheet(kind, data) {
    P.sheet = { kind, data };
    render();
  }
  function closeSheet() {
    P.sheet = null;
    render();
  }

  /** A day of a poll with several moments: a column per moment (with how many are free), a row per person. */
  function dayGrid(date) {
    const parts = partsOf(P.s);
    const hm = heat(P.s, P.people);
    const keys = parts.map((p) => slotKey(date, p));
    const head = h("tr", {}, h("th", { class: "corner", scope: "col" }),
      keys.map((k, i) => {
        const x = hm.get(k);
        const free = x.counts[YES];
        const bar = h("span", { class: `heat-bar ${x.people ? "" : "s0"}` });
        if (x.people) bar.style.background = heatColor(x.score);
        return h("th", { scope: "col", dataset: { part: parts[i] } },
          h("span", { class: "moment-name", text: t(`part_${parts[i]}`) }), bar,
          h("span", { class: "free", text: t("freeCount", { n: free }) }));
      }));
    const rows = P.people.map((person) => {
      const name = h("th", { scope: "row", title: person.name, text: person.name }); // a long name wraps, never cut (fitNames)
      if (!hasAnswered(person)) {
        return h("tr", { class: `waiting ${person.id === P.me ? "me" : ""}` }, name, h("td", { colspan: String(keys.length), class: "not-yet", text: t("waiting") }));
      }
      return h("tr", { class: person.id === P.me ? "me" : "" }, name,
        keys.map((k) => {
          const st = shown(person.answers.get(k));
          // a short word in the cell (it has to fit 4 moments at 390 px), the full one for the eye and the ear
          const full = t(STATUS_NAMES[st === BLANK ? NO : st]);
          return h("td", { class: st === BLANK ? "cant" : `s${st}`, title: full, "aria-label": full, text: t(`cell${st === BLANK ? NO : st}`) });
        }));
    });
    return h("div", { class: "day-grid-wrap" }, h("table", { class: `day-grid parts-${parts.length}` }, h("thead", {}, head), h("tbody", {}, rows)));
  }

  function sheetView() {
    if (!P.sheet) return null;
    const { kind, data } = P.sheet;
    if (kind === "day" && !daysOf(P.s).includes(data.date)) {
      P.sheet = null; // a live edit took this day out of the poll: the sheet goes, the page behind it is drawn
      return null;
    }
    let title = "";
    let body = [];
    if (kind === "day" && partsOf(P.s).length > 1) {
      // every moment of the day side by side, one row per person: the whole day in one look
      title = shortDate(data.date);
      body = [dayGrid(data.date)];
    } else if (kind === "day") {
      title = shortDate(data.date);
      const keys = partsOf(P.s).length ? partsOf(P.s).map((p) => slotKey(data.date, p)) : [data.date];
      body = keys.map((k) => {
        const [, p] = k.split(":");
        const statusIn = (x) => (hasAnswered(x) ? x.answers.get(k) || NO : BLANK);
        const groups = [YES, MAYBE, IFNEEDED, NO, BLANK].map((st) => [st, P.people.filter((x) => statusIn(x) === st).map((x) => x.name)]);
        return h("div", { class: "who" },
          keys.length > 1 ? h("h4", { text: t(`part_${p}`) }) : null,
          groups.filter(([, names]) => names.length).map(([st, names]) =>
            h("p", { class: "who-line" }, h("span", { class: `tag s${st}`, text: `${t(STATUS_NAMES[st])} · ${names.length}` }), " ", names.join(", "))));
      });
    } else if (kind === "window") {
      const w = data;
      title = windowLabel(P.s, w);
      body = [
        [YES, MAYBE, IFNEEDED, NO].filter((st) => w.who[st].length).map((st) =>
          h("p", { class: "who-line" }, h("span", { class: `tag s${st}`, text: `${t(STATUS_NAMES[st])} · ${w.who[st].length}` }), " ", w.who[st].join(", "))),
        (P.waiting || []).length ? h("p", { class: "who-line" }, h("span", { class: "tag s0", text: `${t("waiting")} · ${P.waiting.length}` }), " ", P.waiting.join(", ")) : null,
        w.travelNo.length ? h("p", { class: "muted", text: t("travelNo", { names: w.travelNo.join(", ") }) }) : null,
        w.extend ? extendView(w.extend, true) : null,
      ];
    } else if (kind === "moment") {
      const parts = partsOf(P.s);
      title = t("momentTitle");
      const opt = (p) => h("button", {
        type: "button", class: `opt ${P.part === p ? "on" : ""}`, id: `moment-${p || "all"}`, "aria-pressed": P.part === p ? "true" : "false",
        onclick: () => { P.part = p; closeSheet(); },
      }, miniDisc(parts, p), h("span", {}, h("strong", { text: p ? t(`part_${p}`) : t("wholeDay") }), h("small", { text: p ? bandPos(parts, p) : t("allMoments", { n: parts.length }) })));
      body = h("div", { class: "sheet-actions" },
        h("p", { class: "muted", text: t("momentHelp") }),
        opt(null), parts.map(opt));
    } else if (kind === "person") {
      const p = P.people.find((x) => x.id === data);
      if (!p) return null;
      title = p.name;
      body = h("div", { class: "sheet-actions" },
        h("button", { type: "button", class: "btn primary", text: t("fillAs", { name: p.name }), onclick: () => { setMe(p.id); P.tab = "me"; closeSheet(); } }),
        h("button", {
          type: "button", class: "btn danger", text: t("removePerson"),
          onclick: async () => {
            if (!confirm(t("removeConfirm", { name: p.name }))) return;
            await send(() => api.deletePerson(P.id, p.id)).catch(() => {});
            P.sheet = null;
            P.pending = true;
            settle();
          },
        }));
    }
    return h("div", { class: "sheet-wrap", onclick: (e) => { if (e.target.classList.contains("sheet-wrap")) closeSheet(); } },
      h("section", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": title },
        h("header", {}, h("h3", { text: title }), h("button", { type: "button", class: "x", "aria-label": t("close"), text: "×", onclick: closeSheet })),
        body));
  }

  function extendView(x, full = false) {
    if (!x || !x.of) return null;
    const lines = [];
    if (x.best) lines.push(h("p", { class: "extend", text: t("extendTo", { n: x.best.length, k: x.of, from: shortDate(x.best.from), to: shortDate(x.best.to) }) }));
    if (full) {
      for (const [d, names] of Object.entries(x.drop).sort()) if (names.length) lines.push(h("p", { class: "muted", text: t("extendDrop", { date: shortDate(d), names: names.join(", ") }) }));
    }
    return lines;
  }

  /* ---- sections ---- */

  function header() {
    const s = P.s;
    const exp = P.data.expiresAt;
    const soon = exp - nowMs() <= WARN_DAYS * 86400000;
    const desc = s.description
      ? h("div", { class: "desc" }, h("p", { class: "desc-text", text: s.description }))
      : null;
    // copying the link and editing the poll are done once: small, in the top bar, so the poll reads first
    return h("header", { class: "band band-hero poll-head" },
      brandBar(
        h("button", {
          type: "button", class: "head-tool", id: "share", text: t("share"),
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(location.href);
              toast(t("copied"));
            } catch {
              prompt(t("share"), location.href);
            }
          },
        }),
        h("button", { type: "button", class: "head-tool", id: "edit", text: t("editPoll"), onclick: () => { P.editing = true; render(); } })),
      h("h1", { class: "poll-title", text: s.title }),
      partsOf(s).length ? h("p", { class: "asks", text: t(partsOf(s).length === 1 ? "askedForOne" : "askedFor", { parts: partsPhrase(partsOf(s)) }) }) : null,
      desc,
      h("p", { class: `expiry ${soon ? "soon" : ""}`, text: soon ? t("expiresSoon", { date: longDate(dateFromMs(exp)) }) : t("keptUntil", { date: longDate(dateFromMs(exp)) }) }));
  }

  function recap() {
    const r = rank(P.s, P.people);
    P.windows = r.windows;
    P.waiting = r.waiting;
    return h("section", { class: "band band-recap", "aria-label": t("bestDates") },
      h("h2", { class: "band-title", text: t("bestDates") }),
      r.windows.length
        ? h("ol", { class: "recap" }, r.windows.map((w, i) =>
          h("li", {},
            h("button", {
              type: "button", class: `win ${i === 0 ? "first" : ""}`, dataset: { rank: String(i + 1) },
              onclick: () => {
                if (P.tab === "me" || P.tab === "table") P.tab = "all";
                openSheet("window", w);
              },
            },
            h("span", { class: "rank", text: String(i + 1) }),
            h("strong", { class: "when", text: windowLabel(P.s, w) }),
            h("span", { class: "counts" },
              [YES, MAYBE, IFNEEDED].map((st) => w.counts[st] ? h("span", { class: `n s${st}`, title: t(STATUS_NAMES[st]), text: String(w.counts[st]) }) : null),
              w.no ? h("span", { class: "n s4", text: t("noCount", { n: w.no }) }) : null),
            w.extend?.best ? h("span", { class: "ext", text: `↔ ${w.extend.best.length}` }) : null))))
        : h("p", { class: "muted", text: t("noAnswersYet") }),
      r.windows.length && r.waiting.length ? h("p", { class: "waiting", text: t("waitingNames", { names: r.waiting.join(", ") }) }) : null);
  }

  function tabs() {
    const tab = (k, label, dot = false) => h("button", { type: "button", role: "tab", class: `tab ${P.tab === k ? "on" : ""}`, "aria-selected": P.tab === k ? "true" : "false", dataset: { tab: k }, onclick: () => { P.tab = k; render(); } },
      label, dot ? h("span", { class: "draft-dot", title: t("draftDot"), "aria-label": t("draftDot") }) : null);
    return h("nav", { class: "band band-tabs", role: "tablist" },
      tab("me", t("tabMe"), P.draft.size > 0), tab("all", `${t("tabAll")} · ${P.people.length}`), tab("table", t("tabTable")));
  }

  function picker() {
    let name = "";
    let error = "";
    const box = h("section", { class: "picker" });
    const draw = () => {
      put(box, 
        h("h2", { class: "section-title", text: t("whoAreYou") }),
        P.people.length ? h("p", { class: "muted", text: t("pickName") }) : null,
        P.people.length ? h("div", { class: "chips names" }, P.people.map((p) =>
          h("button", { type: "button", class: "chip name", text: p.name, onclick: () => { setMe(p.id); render(); } }))) : null,
        h("form", {
          class: "add-name",
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              const r = await send(() => api.addPerson(P.id, name));
              setMe(r.id);
              P.pending = true;
              settle();
            } catch (err) {
              error = errorText(err);
              draw();
            }
          },
        },
        h("input", { name: "name", maxlength: String(LIMITS.name), placeholder: t("yourName"), "aria-label": t("yourName"), autocomplete: "name", value: name, oninput: (e) => (name = e.target.value) }),
        h("button", { type: "submit", class: "btn primary", text: t("fillCta") })),
        error ? h("p", { class: "error", text: error }) : null);
    };
    draw();
    return box;
  }

  function meBar() {
    const me = mePerson();
    const travelSel = P.s.travel !== "none" || me.travel
      ? h("label", { class: "travel" }, h("span", { text: t("myTravel") }),
        h("select", {
          name: "travel",
          onchange: (e) => {
            const v = e.target.value || null;
            me.travel = v;
            send(() => api.editPerson(P.id, me.id, { travel: v })).catch(() => {});
            render();
          },
        },
        h("option", { value: "", text: `${t("travelDefault")} (${t(`travel_${P.s.travel}`)})`, selected: me.travel ? null : true }),
        TRAVELS.map((v) => h("option", { value: v, text: t(`travel_${v}`), selected: me.travel === v ? true : null }))))
      : null;
    return h("div", { class: "mebar" },
      h("p", { class: "blank-hint", text: t("blankHint") }),
      h("p", {}, `${t("youAre")} `, h("strong", { text: me.name }), " · ",
        h("button", { type: "button", class: "link", text: t("change"), onclick: () => { setMe(null); render(); } }),
        " · ",
        h("button", { type: "button", class: "link", text: t("rename"), onclick: async () => {
          const n = prompt(t("rename"), me.name);
          if (!n || n === me.name) return;
          try {
            await send(() => api.editPerson(P.id, me.id, { name: n }));
            me.name = n.trim();
            P.pending = true;
            settle();
          } catch { /* toast shown */ }
        } })),
      travelSel);
  }

  /** What each band of a day's disc is, or which one the brush fills now (polls with 2 moments or more). */
  function bandsLegend() {
    const parts = partsOf(P.s);
    if (parts.length < 2) return null;
    const only = P.tab === "me" && P.part;
    return h("p", { class: "bands-legend" }, miniDisc(parts, only ? P.part : null),
      h("span", { text: only
        ? t("fillingOnly", { part: t(`part_${P.part}`), pos: bandPos(parts, P.part) })
        : t("bandsOrder", { parts: parts.map((p) => t(`part_${p}`).toLowerCase()).join(", ") }) }));
  }

  function months() {
    const s = P.s;
    const first = dayNumber(s.start);
    const last = dayNumber(s.end);
    const out = [];
    let d = new Date(first * 86400000);
    d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    while (d.getTime() / 86400000 <= last) {
      out.push(d.toISOString().slice(0, 10));
      d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    }
    return out;
  }

  function calendar(mode) {
    const s = P.s;
    const allowed = new Set(daysOf(s));
    const parts = partsOf(s);
    const me = mePerson();
    const hm = mode === "all" ? heat(s, P.people) : null;
    const winDays = new Map();
    if (mode === "all") (P.windows || []).forEach((w, i) => w.days.forEach((d) => { if (!winDays.has(d)) winDays.set(d, i + 1); }));
    const td = today();
    const grid = h("div", { class: `months mode-${mode} ${parts.length ? `parts-${parts.length}` : ""}` });
    for (const m of months()) {
      const n0 = dayNumber(m);
      const dim = new Date(Date.UTC(new Date(n0 * 86400000).getUTCFullYear(), new Date(n0 * 86400000).getUTCMonth() + 1, 0)).getUTCDate();
      const cells = [];
      for (let i = 0; i < weekday(n0); i++) cells.push(h("span", { class: "day pad", "aria-hidden": "true" }));
      for (let i = 0; i < dim; i++) {
        const date = addDays(m, i);
        const on = allowed.has(date);
        const disc = h("span", { class: "disc" });
        const cell = h("div", { class: `day ${on ? "on" : "off"} ${date === td ? "today" : ""} ${weekday(n0 + i) >= 5 ? "we" : ""}`, dataset: { date } }, disc);
        if (on) {
          if (mode === "me" && me) {
            if (!parts.length) disc.className = `disc s${shown(myStatus(date))}`;
            else {
              disc.classList.add("parts");
              disc.append(...parts.map((p) => h("span", { class: bandClass(date, p), dataset: { part: p } })));
            }
          } else if (mode === "all") {
            const keys = parts.length ? parts.map((p) => slotKey(date, p)) : [date];
            let yes = 0;
            let anyNo = false;
            const fill = (k) => {
              const x = hm.get(k);
              yes = Math.max(yes, x.counts[YES]);
              if (x.counts[NO]) anyNo = true; // someone who answered cannot (left it blank)
              return x.people ? heatColor(x.score) : null; // hatched until someone answers
            };
            if (!parts.length) {
              const c = fill(date);
              if (c) disc.style.background = c;
              else disc.className = "disc s0";
            } else {
              disc.classList.add("parts");
              disc.append(...keys.map((k) => {
                const c = fill(k);
                const b = h("span", { class: `band-part ${c ? "" : "s0"}`, dataset: { part: k.split(":")[1] } });
                if (c) b.style.background = c;
                return b;
              }));
            }
            if (yes) cell.append(h("span", { class: "yes-count", text: String(yes) }));
            if (anyNo) cell.append(h("span", { class: "no-dot", "aria-hidden": "true" }));
            if (winDays.has(date)) {
              cell.classList.add("win-day");
              cell.append(h("span", { class: "win-rank", text: String(winDays.get(date)) }));
            }
          }
        }
        disc.prepend(h("span", { class: "num", text: String(i + 1) }));
        cells.push(cell);
      }
      grid.append(h("section", { class: "month" },
        h("h3", { class: "month-title", text: monthTitle(m) }),
        h("div", { class: "weekhead", "aria-hidden": "true" }, [...t("weekdayInitials")].map((c, i) => h("span", { class: i >= 5 ? "we" : "", text: c }))),
        h("div", { class: "grid" }, cells)));
    }
    if (mode === "me") attachGestures(grid);
    if (mode === "all") {
      grid.addEventListener("click", (e) => {
        const cell = e.target.closest(".day.on");
        if (!cell) return;
        openSheet("day", { date: cell.dataset.date }); // the whole day, wherever the day was touched
      });
    }
    return grid;
  }

  function table() {
    const s = P.s;
    const parts = partsOf(s);
    const slots = P.slots;
    const head = h("tr", {}, h("th", { class: "corner", scope: "col" }));
    let prevMonth = "";
    for (const k of slots) {
      const [d, p] = k.split(":");
      const month = d.slice(0, 7);
      const newMonth = month !== prevMonth;
      prevMonth = month;
      const n = dayNumber(d);
      head.append(h("th", { scope: "col", class: `${newMonth ? "m-start" : ""} ${weekday(n) >= 5 ? "we" : ""}`, dataset: newMonth ? { month: monthTitle(`${month}-01`).slice(0, 3) } : {} },
        h("span", { class: "wd", text: t("weekdayInitials")[weekday(n)] }),
        h("span", { class: "dn", text: p ? t(`part_${p}`).slice(0, 1) : String(Number(d.slice(8))) })));
    }
    const rows = P.people.map((person) =>
      h("tr", { class: `${person.id === P.me ? "me" : ""} ${hasAnswered(person) ? "" : "waiting"}` },
        h("th", { scope: "row" }, h("button", { type: "button", class: "who-btn", text: person.name, title: hasAnswered(person) ? null : t("waiting"), onclick: () => openSheet("person", person.id) })),
        slots.map((k) => h("td", { class: `c s${shown(person.answers.get(k))}` }))));
    return h("div", { class: "table-wrap" },
      P.people.length ? h("p", { class: "muted", text: t("table_hint") }) : null,
      h("div", { class: "scroller" }, h("table", { class: `grid-table ${parts.length ? "with-parts" : ""}` }, h("thead", {}, head), h("tbody", {}, rows))));
  }

  /** The line above the bar: what to do first, what is not sent yet, or that it was sent. */
  function fillHint() {
    const parts = partsOf(P.s);
    const box = (kind, text, small) => h("div", { class: `fill-hint ${kind}`, role: "status" }, h("strong", { text }), small ? h("small", { text: small }) : null);
    if (P.draft.size) {
      const n = draftDays();
      // while a send is on its way the days are still in the draft: the line says they are being sent
      return box("draft", t(n === 1 ? "draftOne" : "draftMany", { n }), sendingNow() ? t("sendingNow") : t("draftHelp"));
    }
    if (!hasAnswered(mePerson())) return box("first", t(parts.length > 1 ? "firstHintMoments" : "firstHint"), t("periodTip"));
    if (P.sent) return box("ok", t("sentTitle"), t("sentHelp"));
    return null;
  }

  function brushBar() {
    const parts = partsOf(P.s);
    const n = draftDays();
    return h("div", { class: "brushbar", role: "toolbar", "aria-busy": sendingNow() ? "true" : null },
      fillHint(),
      parts.length > 1 ? h("button", {
        type: "button", class: `moment ${P.part ? "on" : ""}`, id: "moment", "aria-haspopup": "dialog",
        onclick: () => openSheet("moment"),
      }, h("strong", { text: `${t("momentBtn", { name: P.part ? t(`part_${P.part}`) : t("wholeDay") })} ▾` }),
      h("small", { text: P.part ? bandPos(parts, P.part) : t("momentsCount", { n: parts.length }) })) : null,
      h("div", { class: "brushes" },
        BRUSHES.map((st) =>
          h("button", {
            type: "button",
            class: `brush s${st} ${P.brush === st ? "on" : ""}`,
            "aria-pressed": P.brush === st ? "true" : "false",
            title: st === IFNEEDED ? t("ifNeededHelp") : null,
            dataset: { status: String(st) },
            onclick: () => { P.brush = st; render(); },
          }, h("span", { text: brushName(st) })))),
      h("div", { class: "tools" },
        h("button", { type: "button", class: "tool", id: "discard", disabled: !P.draft.size || sendingNow(), text: t("discard"), onclick: discard }),
        h("button", { type: "button", class: "tool go", id: "validate", disabled: !P.draft.size || sendingNow(), text: n ? t("validateN", { n }) : t("validate"), onclick: validate })));
  }

  function editForm() {
    const s = { ...P.s };
    const errors = P.editErrors;
    const box = h("main", { class: "page guide edit" });
    const set = (patch) => {
      Object.assign(s, patch);
      draw();
    };
    const draw = () => {
      put(box, 
        h("h2", { class: "step-title", text: t("editPoll") }),
        aboutFields(s, set, errors),
        h("div", { class: "field" }, h("span", { text: t("stepKind") }),
          choice(KINDS.map((k) => [k, t(`kind_${k}`)]), s.kind, (kind) => set({ kind, length: kind === "days" ? Math.max(LIMITS.minDays, s.length) : s.length, ...(kind === "moment" && s.precision === "day" ? { precision: "quarter", parts: "maen" } : {}) }), "compact")),
        whenFields(s, set),
        s.kind !== "moment" ? h("div", { class: "field" }, h("span", { text: t("stepTravel") }), travelChoice(s, set)) : null,
        errors.when ? h("p", { class: "error", text: errors.when }) : null,
        h("div", { class: "actions" },
          h("button", { type: "button", class: "btn ghost", text: t("cancel"), onclick: () => { P.editing = false; P.editErrors = {}; render(); } }),
          h("button", {
            type: "button", class: "btn primary", id: "save", text: t("save"),
            onclick: async () => {
              const v = normalizeSettings(s, P.s);
              if (!v.ok) {
                P.editErrors = { [["title", "description"].includes(v.field) ? v.field : "when"]: t(`error_${v.error}`) };
                return render();
              }
              try {
                await send(() => api.settings(P.id, v.value));
                P.editing = false;
                P.editErrors = {};
                P.pending = true;
                settle();
              } catch (e) {
                P.editErrors = { when: errorText(e) };
                render();
              }
            },
          })));
    };
    draw();
    return box;
  }

  function render() {
    if (P.left) return;
    if (P.notFound) {
      put(root, 
        h("header", { class: "band band-hero small" }, brandBar(), h("h1", { class: "hero-title", text: t("notFound") })),
        h("main", { class: "page" }, h("a", { class: "cta dark", href: "/", "data-link": "", text: t("goHome") })));
      document.documentElement.dataset.state = "ready";
      return;
    }
    if (!P.data) return;
    const y = window.scrollY;
    if (P.editing) {
      put(root, header(), editForm());
    } else {
      let content;
      if (P.tab === "me") content = mePerson() ? [meBar(), bandsLegend(), calendar("me")] : [picker()];
      else if (P.tab === "all") content = [h("section", { class: "band band-legend" }, legend()), bandsLegend(), calendar("all")];
      else content = [table()];
      const fresh = local.get(`fresh.${P.id}`);
      put(root, 
        header(),
        recap(),
        tabs(),
        h("main", { class: `page poll tab-${P.tab} ${partsOf(P.s).length > 1 ? "with-moment" : ""} ${P.tab === "me" && mePerson() && (P.draft.size || P.sent || !hasAnswered(mePerson())) ? "with-hint" : ""}` }, fresh ? h("p", { class: "fresh", text: t("deleteWarn") }) : null, content),
        P.tab === "me" && mePerson() ? brushBar() : null,
        sheetView());
      fitNames(root);
    }
    document.documentElement.dataset.state = "ready";
    document.documentElement.dataset.tab = P.tab;
    // read by the visual harness: our own saves must not rebuild the page again (a tap would be lost)
    document.documentElement.dataset.renders = String(Number(document.documentElement.dataset.renders || 0) + 1);
    window.scrollTo(0, y);
  }

  load(true).then(() => {
    if (P.notFound || P.left) return; // left before the poll came: no live channel to open
    stop = watch(P.id, (version) => {
      if (version !== null && version <= P.version) return;
      // our own save can be announced before its answer arrives: decide when the save is done
      if (version !== null && P.inflight) {
        P.heard = Math.max(P.heard, version);
        return;
      }
      P.pending = true;
      settle();
    });
    const press = (down) => () => {
      P.pressing = down;
      if (!down) setTimeout(settle, 0);
    };
    const listeners = [["pointerdown", press(true)], ["pointerup", press(false)], ["pointercancel", press(false)]];
    listeners.forEach(([e, f]) => document.addEventListener(e, f, true));
    const stopWatch = stop;
    stop = () => {
      stopWatch();
      listeners.forEach(([e, f]) => document.removeEventListener(e, f, true));
    };
    // first visit after creation: the warning shows once
    setTimeout(() => local.set(`fresh.${P.id}`, null), 0);
  });
}

route();
