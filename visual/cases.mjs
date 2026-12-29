// Visual use cases of datefinder (hosh-management AGENTS.md section 3), listed in TESTING.md "Visual use cases".
// Every case is shot at the 3 widths, each in a fresh browser context (a first-time visitor).
// Data is seeded through the real API with fixed dates (2027), and "today" is pinned on the page
// (localStorage df.today) so every run draws the same calendar. Phones are driven with real touch
// events, desktops with the mouse. Each case also CHECKS what it did, reading the result back from the
// server: these checks are the tests of the front-end (web/js/app.js).
import { setTimeout as sleep } from "node:timers/promises";

import { decodeAnswers, slotsOf } from "../web/js/model.js";

export const WIDTHS = [1400, 1024, 390];
const TODAY = "2027-01-04";
let seq = 0;

/* ---------- seeding through the API ---------- */

async function call(base, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${(seq++ % 250) + 1}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const TRIP = {
  title: "Ski trip with the team",
  description: "Chalet in Les Arcs, 4 rooms.\nBring boots, we share cars from Lyon.",
  kind: "days", length: 3, precision: "day", start: "2027-01-04", end: "2027-03-28", weekdays: "1111111", travel: "half",
};

/** A deterministic group: 6 people, weekends mostly free, a few days erased (blank = impossible) and Maybes. */
async function seedTrip(base, over = {}) {
  const { id } = await call(base, "POST", "/api/polls", { ...TRIP, ...over });
  const names = ["Ana", "Bastien", "Chloé", "Dmitri", "Emma", "Farid"];
  const pids = {};
  let r = 7;
  const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  for (const name of names) {
    const { id: pid } = await call(base, "POST", `/api/polls/${id}/people`, { name });
    pids[name] = pid;
    if (name === "Farid") continue; // one person has not filled anything yet
    await call(base, "POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1, fill: { weekdays: "0000111" } });
    for (const [status, n] of [[0, 8], [2, 6], [3, 5]]) {
      const slots = [];
      for (let i = 0; i < n; i++) slots.push(new Date(Date.UTC(2027, 0, 4 + Math.floor(rnd() * 84))).toISOString().slice(0, 10));
      await call(base, "POST", `/api/polls/${id}/people/${pid}/paint`, { status, slots });
    }
  }
  return { id, pids };
}

async function answersOf(base, id, name) {
  const v = await call(base, "GET", `/api/polls/${id}`);
  const p = v.people.find((x) => x.name === name);
  return p ? decodeAnswers(slotsOf(v.settings), p.answers) : null;
}

/* ---------- page helpers ---------- */

async function must(p, expression, what, ms = 10000) {
  if (!(await p.waitFor(expression, ms))) {
    let seen = "";
    try { seen = JSON.stringify(await p.evaluate(`(() => { try { return (${expression}); } catch (e) { return String(e); } })()`)); } catch { /* gone */ }
    throw new Error(`${what}${seen ? ` (got ${seen})` : ""}`);
  }
}

function assert(cond, what) {
  if (!cond) throw new Error(what);
}

const ready = "document.documentElement.dataset.state === 'ready'";

/** Opens a page of the site with today pinned and, optionally, an identity for a poll. */
async function open(p, base, path, { me, lang, today = TODAY } = {}) {
  await p.goto(`${base}/`);
  await p.evaluate(`(() => {
    localStorage.setItem("df.today", ${JSON.stringify(JSON.stringify(today))});
    ${lang ? `localStorage.setItem("df.lang", ${JSON.stringify(JSON.stringify(lang))});` : ""}
    ${me ? `localStorage.setItem("df.me.${me.id}", ${JSON.stringify(JSON.stringify(me.pid))});` : ""}
    return true;
  })()`);
  await p.goto(base + path);
  await must(p, ready, "the page did not render");
  await sleep(100);
}

const isPhone = (p) => p.evaluate("innerWidth < 600");

/** Centre of an element in the viewport, after scrolling it into view. */
async function centre(p, selector, part = 0.5) {
  const r = await p.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const b = el.getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height * ${part}];
  })()`);
  if (!r) throw new Error(`no element ${selector}`);
  await sleep(50);
  return r;
}

async function click(p, selector) {
  const [x, y] = await centre(p, selector);
  if (await isPhone(p)) {
    // The emulated touch sometimes gives no click event at all (seen 3 times in CI on the P4 Send tap,
    // with #validate enabled under the finger and nothing redrawn). On a button or a link, and only when
    // the page received no click event whatever, the tap is made once more and the log says so. A click
    // that arrives and does nothing still fails the case, and so does a second tap with no click.
    // Never on a target that is off at any moment of the first tap (before it, at each touch and pointer
    // event, or for an instant in between: a page handler that turns it off then on again): a real
    // finger does nothing there, and the case must see that.
    const sel = JSON.stringify(selector);
    const retryable = () => p.evaluate(`(() => { const b = document.querySelector(${sel})?.closest("button, a"); return !!b && !b.disabled && b.getAttribute("aria-disabled") !== "true"; })()`);
    for (let attempt = 1; ; attempt++) {
      const canRetry = attempt === 1 && (await retryable());
      await p.evaluate(`(() => {
        const off = (b) => !b || b.disabled || b.getAttribute("aria-disabled") === "true";
        const target = () => document.querySelector(${sel})?.closest("button, a");
        const look = () => { if (off(target())) window.__offDuringTap = true; };
        if (!window.__clickSpy) {
          window.__clickSpy = true;
          for (const t of ["touchstart", "touchend", "pointerdown", "pointerup", "click"]) {
            document.addEventListener(t, () => { window.__seen.push(t); window.__look?.(); setTimeout(() => window.__look?.(), 0); }, true);
          }
        }
        window.__seen = [];
        window.__offDuringTap = false;
        window.__look = look;
        // an attribute that turns the target off, even for an instant (the records keep the old value)
        window.__tapWatch?.disconnect();
        const b = target();
        window.__tapWatch = new MutationObserver((records) => {
          for (const r of records) {
            if (r.target !== b) continue;
            if (off(b) || (r.attributeName === "disabled" ? r.oldValue !== null : r.oldValue === "true")) window.__offDuringTap = true;
          }
        });
        if (b) window.__tapWatch.observe(b, { attributes: true, attributeFilter: ["disabled", "aria-disabled"], attributeOldValue: true });
        return true;
      })()`);
      await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await sleep(60);
      await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      if (!canRetry || (await p.waitFor("window.__seen.includes('click')", 400))) break;
      const seen = (await p.evaluate("window.__seen.join(' ')")) || "nothing";
      if (await p.evaluate("(() => { window.__look?.(); return window.__offDuringTap === true; })()")) {
        console.log(`  note: the tap on ${selector} gave no click event (the page got: ${seen}), and the target was off during the tap: not tapped again`);
        break;
      }
      console.log(`  note: the tap on ${selector} gave no click event at all (touch emulation; the page got: ${seen}); tapped once more`);
    }
    await p.evaluate("(() => { window.__tapWatch?.disconnect(); window.__look = null; return true; })()").catch(() => {}); // the tap may have opened another page
  } else {
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  }
  await sleep(120);
}

/** A press on a day of the calendar that lasts `ms` (a long-press when ≥ 450), at `part` of its height. */
async function press(p, selector, ms, part = 0.5) {
  const [x, y] = await centre(p, selector, part);
  if (await isPhone(p)) {
    await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await sleep(ms);
    await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(ms);
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  }
  await sleep(150);
}

/** Presses on an element and keeps it down; returns the release. */
async function hold(p, selector) {
  const [x, y] = await centre(p, selector);
  const phone = await isPhone(p);
  if (phone) await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  else {
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  }
  return async () => {
    if (phone) await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    else await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    await sleep(150);
  };
}

/** Drags from one day to another along a week row (horizontal: on a phone it paints, not scrolls). */
async function drag(p, from, to) {
  const [x0, y0] = await centre(p, from);
  const [x1, y1] = await p.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(to)}).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  const steps = 12;
  if (await isPhone(p)) {
    await p.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= steps; i++) {
      await p.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps }] });
      await sleep(16);
    }
    await p.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y: y0 });
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x: x0, y: y0, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, buttons: 1 });
      await sleep(16);
    }
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x1, y: y1, button: "left", buttons: 0, clickCount: 1 });
  }
  await sleep(200);
}

const day = (d) => `.day.on[data-date="${d}"] .disc`;

/** "Validate": sends my draft, then waits until the page says it is sent. */
async function sendDraft(p) {
  await must(p, "document.querySelector('#validate') && !document.querySelector('#validate').disabled", "there is nothing to send (Validate is disabled)");
  await click(p, "#validate");
  await must(p, "document.querySelector('#validate').disabled && !document.querySelector('.fill-hint.draft')", "the draft was not sent");
}

/** Picks a brush and waits until the bar shows it picked (on a slow phone the tap can land late). */
async function pick(p, status) {
  const sel = `.brush[data-status="${status}"]`;
  const r0 = await p.evaluate("document.documentElement.dataset.renders");
  await click(p, sel);
  const r1 = await p.evaluate("document.documentElement.dataset.renders");
  const what = await p.evaluate(`(() => {
    const b = document.querySelector('${sel}').getBoundingClientRect();
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return (at?.tagName || 'none') + '.' + (at?.className || '') + ' in ' + (at?.closest('button')?.className || 'no button') + ' ' + JSON.stringify([Math.round(b.top), Math.round(b.height), innerHeight, document.activeElement?.tagName]);
  })()`);
  await must(p, `document.querySelector('.brush.on')?.dataset.status === '${status}'`, `the brush ${status} was not picked (at its centre: ${what}; renders ${r0} → ${r1})`);
}

/** The draft line above the bar, or null. */
const draftLine = "(document.querySelector('.fill-hint.draft strong')?.textContent || null)";

/** Waits until the server holds `expected` (Map slot -> status subset) for `name`. */
async function serverHas(base, id, name, expected, what) {
  const end = Date.now() + 8000;
  let got;
  while (Date.now() < end) {
    got = await answersOf(base, id, name);
    if (got && Object.entries(expected).every(([k, v]) => (got.get(k) || 0) === v)) return got;
    await sleep(100);
  }
  const seen = Object.fromEntries(Object.keys(expected).map((k) => [k, got?.get(k) || 0]));
  throw new Error(`${what}: server has ${JSON.stringify(seen)}, expected ${JSON.stringify(expected)}`);
}

/** Gives the first element matching `selector` whose text is `text` an id, and returns `#id`. */
async function byText(p, selector, text, id) {
  const ok = await p.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)});
    if (el) el.id = ${JSON.stringify(id)};
    return !!el;
  })()`);
  if (!ok) throw new Error(`no ${selector} reading "${text}"`);
  return `#${id}`;
}

const tabCount = (n) => `document.querySelector('[data-tab="all"]').textContent.includes('· ${n}')`;

/* ---------- cases ---------- */

export const CASES = [
  // ---------- home ----------
  { id: "H1-home", path: "/", dark: true, steps: (p, base) => open(p, base, "/") },
  {
    id: "H2-home-french", path: "/",
    steps: async (p, base) => {
      await open(p, base, "/");
      await click(p, "button.lang");
      await must(p, "document.documentElement.lang === 'fr' && /Créer un sondage/.test(document.body.textContent)", "the switch did not turn the page to French");
      await must(p, "localStorage.getItem('df.lang') === '\"fr\"'", "the language is not remembered");
    },
  },

  {
    id: "H3-my-polls", path: "/",
    steps: async (p, base) => {
      // every poll opened on this device is listed on the home page, the last one seen first
      const { id: trip } = await seedTrip(base);
      const { id: dinner } = await call(base, "POST", "/api/polls", { title: "Team dinner", description: "", kind: "moment", precision: "quarter", parts: "aen", start: "2027-01-04", end: "2027-01-31", weekdays: "1111111" });
      await open(p, base, `/p/${trip}`);
      await p.goto(`${base}/p/${dinner}`);
      await must(p, "document.querySelector('.poll-title')?.textContent === 'Team dinner'", "the second poll did not open");
      await p.goto(`${base}/`);
      const list = "[...document.querySelectorAll('.poll-list a')].map((a) => a.textContent + ' ' + a.getAttribute('href')).join(' | ')";
      await must(p, `${list} === ${JSON.stringify(`Team dinner /p/${dinner} | Ski trip with the team /p/${trip}`)}`, "the home page does not list both polls, last seen first");
      // a link opens its poll
      await click(p, ".poll-list li:nth-child(2) a");
      await must(p, "document.querySelector('.poll-title')?.textContent === 'Ski trip with the team'", "the link did not open the poll");
      await p.goto(`${base}/`);
      await must(p, `${list} === ${JSON.stringify(`Ski trip with the team /p/${trip} | Team dinner /p/${dinner}`)}`, "the poll just seen is not first");
      // × forgets a poll on this device only
      await click(p, ".poll-list li:nth-child(2) .forget");
      await must(p, `${list} === ${JSON.stringify(`Ski trip with the team /p/${trip}`)}`, "× did not remove the poll from the list");
      assert((await p.evaluate("JSON.parse(localStorage.getItem('df.polls')).length")) === 1, "the forgotten poll is still stored");
      assert((await call(base, "GET", `/api/polls/${dinner}`)).id === dinner, "the forgotten poll was deleted on the server");
    },
  },

  // ---------- creator guide (BRIEF D6) ----------
  { id: "N1-guide-kind", path: "/", steps: (p, base) => open(p, base, "/new") },
  {
    id: "N2-guide-when", path: "/",
    steps: async (p, base) => {
      await open(p, base, "/new");
      await click(p, '[data-kind="days"]');
      await must(p, "document.querySelector('main').dataset.step === 'when' && document.querySelector('output[name=length]').textContent === '3'", "several days did not lead to the dates with 3 days");
      await click(p, ".stepper button:last-child");
      await must(p, "document.querySelector('output[name=length]').textContent === '4'", "the + did not add a day");
    },
  },
  {
    id: "N3-guide-travel", path: "/",
    steps: async (p, base) => {
      await open(p, base, "/new");
      await click(p, '[data-kind="weekend"]');
      await click(p, "#next");
      await must(p, "document.querySelector('main').dataset.step === 'travel'", "no travel step for a weekend");
      // Back returns to the dates, with the weekend kept; Next comes back here
      await click(p, await byText(p, ".actions .btn.ghost", "Back", "t-back"));
      await must(p, "document.querySelector('main').dataset.step === 'when' && !!document.querySelector('#next')", "Back did not return to the dates");
      await click(p, "#next");
      await must(p, "document.querySelector('main').dataset.step === 'travel'", "Next after Back did not come back to the travel step");
      await must(p, "document.querySelector('.choice.on').dataset.value === 'half'", "a weekend does not start with half a day of travel");
      await click(p, '.choice[data-value="full"]');
      await must(p, "document.querySelector('.choice.on').dataset.value === 'full'", "the choice did not change");
    },
  },
  {
    id: "N4-guide-title-missing", path: "/", mask: [".quota"],
    steps: async (p, base) => {
      await open(p, base, "/new");
      await click(p, '[data-kind="moment"]');
      await must(p, "document.querySelectorAll('.chips.parts .chip.on').length === 4", "a moment does not offer the 4 parts of the day");
      await click(p, "#next");
      await must(p, "document.querySelector('main').dataset.step === 'about'", "a moment should skip the travel question");
      await click(p, "#create");
      await must(p, "/A title is needed/.test(document.querySelector('.error')?.textContent || '')", "no error for a missing title");
      await must(p, "location.pathname === '/new'", "the poll was created without a title");
      // the harness gives this address a huge quota: more than 5 left means the guide says nothing (owner, 2026-12-29)
      await must(p, "!document.querySelector('.quota') && !/polls? left|admin/i.test(document.querySelector('main').innerText)", "the quota is mentioned while more than 5 polls are left");
    },
  },
  {
    // the quota is said only from 5 polls left (owner, 2026-12-29); the harness's own quota is huge, so the
    // page is given the answer of GET /api/quota through the browser (the server's count is tested in test/)
    id: "N8-guide-quota-left", path: "/",
    steps: async (p, base) => {
      let quota = { used: 4, left: 6, max: 10, nextAt: null };
      const off = p.on("Fetch.requestPaused", (e) => p.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(quota)).toString("base64"),
      }).catch(() => {}));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/quota", requestStage: "Request" }] });
      const toAbout = async () => {
        await open(p, base, "/new");
        await click(p, '[data-kind="moment"]');
        await click(p, "#next");
        await must(p, "document.querySelector('main').dataset.step === 'about'", "the guide did not reach its last step");
        await sleep(200);
      };
      await toAbout();
      await must(p, "!document.querySelector('.quota') && !/polls? left|admin/i.test(document.querySelector('main').innerText)", "6 polls left, and the quota is mentioned");
      quota = { used: 5, left: 5, max: 10, nextAt: null };
      await toAbout();
      await must(p, "document.querySelector('.quota:not(.none)')?.textContent === \"Polls left for this address: 5 of 10 every 2 months. Need more? Contact the site's admin.\"", "5 polls left: no line, or not the count, the 10 and the admin");
      await must(p, "!document.querySelector('#create').disabled", "Create is off with polls left");
      await p.send("Fetch.disable");
      off();
    },
  },
  {
    id: "N9-guide-quota-none", path: "/",
    steps: async (p, base) => {
      const quota = { used: 10, left: 0, max: 10, nextAt: Date.UTC(2027, 1, 20, 12) };
      const off = p.on("Fetch.requestPaused", (e) => p.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(quota)).toString("base64"),
      }).catch(() => {}));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/quota", requestStage: "Request" }] });
      await open(p, base, "/new", { lang: "fr" });
      await click(p, '[data-kind="moment"]');
      await click(p, "#next");
      await must(p, "document.querySelector('main').dataset.step === 'about'", "the guide did not reach its last step");
      await must(p, "/^Cette adresse a créé ses 10 sondages des 2 derniers mois\\. Prochain possible le .*20 février 2027.*\\. Besoin de plus \\? Contactez l'administrateur du site\\.$/.test(document.querySelector('.quota.none')?.textContent || '')", "0 left in French: no line, or not the 10, the next date and the admin");
      await must(p, "document.querySelector('#create').disabled", "Create is on with no poll left");
      await p.send("Fetch.disable");
      off();
    },
  },
  {
    id: "N5-guide-created", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      await open(p, base, "/new");
      await click(p, '[data-kind="day"]');
      await must(p, "/The dates offered run from 4 January 2027 to 4 April 2027/.test(document.querySelector('.suggest').textContent) && !document.querySelector('input[name=start]')", "any time soon should suggest the next 3 months, dates folded");
      await click(p, "#change-dates");
      await p.evaluate(`(() => { const set = (n, v) => { const el = document.querySelector('input[name=' + n + ']'); el.value = v; el.dispatchEvent(new Event('change')); }; set('start', '2027-02-01'); return true; })()`);
      await sleep(50);
      await p.evaluate(`(() => { const el = document.querySelector('input[name=end]'); el.value = '2027-03-31'; el.dispatchEvent(new Event('change')); return true; })()`);
      await click(p, "#next");
      await click(p, "#next");
      await p.evaluate(`(() => { const t = document.querySelector('input[name=title]'); t.value = 'Birthday picnic'; t.dispatchEvent(new Event('input')); const d = document.querySelector('textarea[name=description]'); d.value = 'In the park, bring a blanket'; d.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, "#create");
      await must(p, "/^\\/p\\/[A-Za-z0-9_-]{22}$/.test(location.pathname) && document.querySelector('.poll-title')?.textContent === 'Birthday picnic'", "the poll page did not open after creation");
      await must(p, "!!document.querySelector('.fresh')", "no deletion warning right after creation");
      const id = await p.evaluate("location.pathname.slice(3)");
      const v = await call(base, "GET", `/api/polls/${id}`);
      assert(v.settings.kind === "day" && v.settings.start === "2027-02-01" && v.settings.end === "2027-03-31", `stored settings ${JSON.stringify(v.settings)}`);
      assert(v.settings.description === "In the park, bring a blanket", "description not stored");
    },
  },

  {
    id: "N6-guide-around", path: "/",
    steps: async (p, base) => {
      await open(p, base, "/new");
      await click(p, '[data-kind="days"]');
      await click(p, ".stepper button:last-child");
      await click(p, ".stepper button:last-child");
      await click(p, '.choice[data-value="around"]');
      await p.evaluate(`(() => { const el = document.querySelector('input[name=around]'); el.value = '2027-07-15'; el.dispatchEvent(new Event('change')); return true; })()`);
      // 5 days around 15 July, give or take a month (the default for a trip): the last start that fits is 15 Aug
      await must(p, "document.querySelector('[data-flex=m1]').classList.contains('on') && /from 15 June 2027 to 18 August 2027/.test(document.querySelector('.suggest').textContent)", "the suggestion does not follow the date and the length");
      await click(p, '[data-flex="w2"]');
      await must(p, "/from 1 July 2027 to 2 August 2027/.test(document.querySelector('.suggest').textContent)", "give or take 2 weeks is not applied");
      await click(p, ".stepper button:first-child");
      await must(p, "/from 1 July 2027 to 1 August 2027/.test(document.querySelector('.suggest').textContent)", "a shorter event does not shorten the range");
      // dates typed by hand win until "use the suggestion"
      await click(p, "#change-dates");
      await p.evaluate(`(() => { const el = document.querySelector('input[name=end]'); el.value = '2027-08-31'; el.dispatchEvent(new Event('change')); return true; })()`);
      await must(p, "/Your dates: 1 July 2027 to 31 August 2027/.test(document.querySelector('.suggest').textContent) && !!document.querySelector('#use-suggestion')", "a hand-set date is not kept");
      // ... also when the length changes (D26): one day more, one day less, the dates stay
      await click(p, ".stepper button:last-child");
      await must(p, "document.querySelector('output[name=length]').textContent === '5' && /Your dates: 1 July 2027 to 31 August 2027/.test(document.querySelector('.suggest').textContent)", "a length change replaced the hand-set dates");
      await click(p, ".stepper button:first-child");
      await must(p, "document.querySelector('output[name=length]').textContent === '4' && /Your dates: 1 July 2027 to 31 August 2027/.test(document.querySelector('.suggest').textContent)", "a length change replaced the hand-set dates");
      await click(p, '[data-flex="m2"]');
      await must(p, "/from 15 May 2027 to 17 September 2027/.test(document.querySelector('.suggest').textContent)", "changing the flexibility should suggest again");
      await click(p, "#next");
      await click(p, "#next");
      await p.evaluate(`(() => { const t = document.querySelector('input[name=title]'); t.value = 'Summer road trip'; t.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, "#create");
      await must(p, "/^\\/p\\//.test(location.pathname)", "the poll was not created");
      const v = await call(base, "GET", `/api/polls/${await p.evaluate("location.pathname.slice(3)")}`);
      assert(v.settings.start === "2027-05-15" && v.settings.end === "2027-09-17" && v.settings.length === 4, `stored ${JSON.stringify(v.settings)}`);
      await p.goto(`${base}/new`);
      await must(p, ready, "guide");
      await click(p, '[data-kind="days"]');
      await click(p, '.choice[data-value="around"]');
      await p.evaluate(`(() => { const el = document.querySelector('input[name=around]'); el.value = '2027-07-15'; el.dispatchEvent(new Event('change')); return true; })()`);
      await click(p, "#change-dates");
    },
  },

  {
    id: "N7-guide-options", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
      const created = async () => {
        await must(p, "/^\\/p\\/[A-Za-z0-9_-]{22}$/.test(location.pathname)", "the poll was not created");
        const id = await p.evaluate("location.pathname.slice(3)");
        return { id, s: (await call(base, "GET", `/api/polls/${id}`)).settings };
      };
      // a weekend with long weekends too, its dates from the quick range "Next month"
      await open(p, base, "/new");
      await click(p, '[data-kind="weekend"]');
      await click(p, "input[name=longWeekend]");
      await must(p, "document.querySelector('input[name=longWeekend]').checked", "Long weekends too did not tick");
      await click(p, "#change-dates");
      // every quick range: 6 months, 12 months (just under a year), then back to Next month
      const dates = (end) => `document.querySelector('input[name=start]').value === '${TODAY}' && document.querySelector('input[name=end]').value === '${end}'`;
      await click(p, await byText(p, ".chips.quick .chip", "6 months", "t-6m"));
      await must(p, dates(plus(TODAY, 182)), "6 months did not set the dates");
      await click(p, await byText(p, ".chips.quick .chip", "12 months", "t-12m"));
      await must(p, dates(plus(TODAY, 363)), "12 months did not set the dates");
      await click(p, await byText(p, ".chips.quick .chip", "Next month", "t-1m"));
      await must(p, dates(plus(TODAY, 30)), "Next month did not set the dates");
      await click(p, "#next");
      await click(p, "#next");
      await p.evaluate(`(() => { const t = document.querySelector('input[name=title]'); t.value = 'Long weekend'; t.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, "#create");
      let { s } = await created();
      assert(s.kind === "weekend" && s.longWeekend === true && s.start === TODAY && s.end === plus(TODAY, 30), `stored ${JSON.stringify(s)}`);
      // several days: Day and evening, without the evening, on weekdays only
      await p.goto(`${base}/new`);
      await must(p, ready, "guide");
      await click(p, '[data-kind="days"]');
      await click(p, '.choice[data-value="half"]');
      await must(p, "document.querySelectorAll('.chips.parts .chip.on').length === 2", "Day and evening does not offer its 2 parts");
      await click(p, await byText(p, ".chips.parts .chip", "Evening", "t-evening"));
      await must(p, "document.querySelectorAll('.chips.parts .chip.on').length === 1", "the Evening toggle did not untick");
      await click(p, ".chips.weekdays .chip:nth-child(6)");
      await click(p, ".chips.weekdays .chip:nth-child(7)");
      await must(p, "[...document.querySelectorAll('.chips.weekdays .chip')].map((c) => c.classList.contains('on') ? 1 : 0).join('') === '1111100'", "the weekday chips did not untick Saturday and Sunday");
      await click(p, "#next");
      await click(p, "#next");
      await p.evaluate(`(() => { const t = document.querySelector('input[name=title]'); t.value = 'Team days'; t.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, "#create");
      const made = await created();
      s = made.s;
      assert(s.kind === "days" && s.precision === "half" && s.parts === "d" && s.weekdays === "1111100", `stored ${JSON.stringify(s)}`);
      // Edit poll: the quick range "3 months", Wednesday off, back to whole days
      const start = s.start < TODAY ? TODAY : s.start;
      await click(p, "#edit");
      await click(p, await byText(p, ".chips.quick .chip", "3 months", "t-3m"));
      await click(p, ".chips.weekdays .chip:nth-child(3)");
      await click(p, await byText(p, ".choice", "Whole days", "t-whole"));
      await must(p, "!document.querySelector('.chips.parts')", "Whole days still offers parts");
      await click(p, "#save");
      await must(p, "!document.querySelector('#save')", "the edit form did not close");
      s = (await call(base, "GET", `/api/polls/${made.id}`)).settings;
      assert(s.start === start && s.end === plus(start, 91) && s.weekdays === "1101100" && s.precision === "day" && s.parts === "", `saved ${JSON.stringify(s)}`);
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  // ---------- a poll: who are you, filling (BRIEF D7, D11) ----------
  {
    id: "P1-picker", path: "/", dark: true, mask: [".expiry"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      await open(p, base, `/p/${id}`, { me: { id, pid: pids.Ana } });
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Ana'", "Ana is not filling");
      // "change" next to my name: back to "Who are you?", and the page forgets who I was
      await click(p, await byText(p, ".mebar button", "change", "t-change"));
      await must(p, "document.querySelectorAll('.chips.names .chip').length === 6 && !document.querySelector('.mebar')", "the 6 names are not offered");
      assert(await p.evaluate(`localStorage.getItem("df.me.${id}") === null`), "the page still remembers Ana");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "P2-new-person", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await p.evaluate(`(() => { const i = document.querySelector('input[name=name]'); i.value = 'Gaëlle'; i.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, ".add-name button");
      await must(p, "!!document.querySelector('.brushbar') && document.querySelector('.mebar strong')?.textContent === 'Gaëlle'", "the new person is not filling");
      const v = await call(base, "GET", `/api/polls/${id}`);
      assert(v.people.some((x) => x.name === "Gaëlle"), "Gaëlle was not saved");
      // the same name in another case is the same person
      await p.evaluate(`(async () => { await fetch('/api/polls/${id}/people', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'gaëlle' }) }); return true; })()`);
      const v2 = await call(base, "GET", `/api/polls/${id}`);
      assert(v2.people.filter((x) => x.name.toLowerCase() === "gaëlle").length === 1, "a second Gaëlle was created");
    },
  },
  {
    id: "P3-me", path: "/", dark: true, mask: [".expiry"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await must(p, "document.querySelector('button[data-tab=\"me\"]')?.textContent === 'Me' && document.querySelector('button[data-tab=\"all\"]')?.textContent.startsWith('Everyone')", "the first tab is not called Me (owner, 2026-12-22)");
      // the rarely used poll tools sit small in the top bar, beside the language, above the title (owner, 2026-12-23)
      await must(p, "(() => { const bar = document.querySelector('.poll-head .brandbar'); const t = [...bar.querySelectorAll('.head-tools button')].map((b) => b.textContent); const title = document.querySelector('.poll-title'); return t.join('|') === 'Copy the link|Edit poll|Français' && !document.querySelector('.head-actions') && bar.getBoundingClientRect().bottom <= title.getBoundingClientRect().top && [...bar.querySelectorAll('.head-tools button')].every((x) => x.getBoundingClientRect().height <= 40); })()", "Copy the link and Edit poll are not small buttons in the top bar, before the title");
      await must(p, `(getComputedStyle(document.querySelector('.poll-head .brand-name')).display === 'none') === (innerWidth <= 480)`, "on a phone the brand should keep its logo only (room for the tools), elsewhere its name");
      await must(p, "[...document.querySelectorAll('.poll-head .head-tools button')].every((x) => x.getBoundingClientRect().right <= innerWidth && x.getBoundingClientRect().left >= 0)", "a top bar tool goes off the screen");
      // "Who are you?": picking my name is enough (no new person), and the page remembers it
      await click(p, await byText(p, ".chips.names .chip", "Ana", "t-ana"));
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Ana' && document.querySelectorAll('.mode-me .day.on').length === 84", "Ana's calendar is not shown");
      // one verb family (owner, 2026-12-23): no "paint", "vote" or "answer" in what a visitor reads
      await must(p, "document.querySelector('.blank-hint')?.textContent === 'Tap or drag over the dates that suit you: a blank date counts as “can\\'t”.'", "the hint under my name is not the tap/drag one");
      await must(p, "!/\\b(paint|vote|voting|answer)/i.test(document.body.innerText)", "a word of the old vocabulary (paint, vote, answer) is still shown");
      assert(await p.evaluate(`JSON.parse(localStorage.getItem("df.me.${id}")) === ${pids.Ana}`), "the page does not remember Ana");
      assert((await call(base, "GET", `/api/polls/${id}`)).people.length === 6, "picking a name created a person");
      await p.evaluate("scrollTo(0, 0)");
      await must(p, "document.querySelector('.brush.on')?.dataset.status === '1'", "the brush does not start on Available");
      // blank = impossible (owner, 2026-12-21): no "No" brush, and the page says what a blank means
      await must(p, "[...document.querySelectorAll('.brush')].map((b) => b.dataset.status).join() === '1,2,3,0'", "the brushes are not Available, Maybe, If needed, Eraser");
      await must(p, "/a blank date counts as “can't”/.test(document.querySelector('.blank-hint')?.textContent || '')", "the page does not say that a blank is impossible");
      // a whole-day poll has no moment button, no band legend and no "moments offered" line
      await must(p, "!document.querySelector('#moment') && !document.querySelector('.bands-legend') && !document.querySelector('.asks')", "a whole-day poll shows moment controls");
      // the bar: Cancel and Validate, both off while nothing changed; no quick fill, no step undo
      await must(p, "[...document.querySelectorAll('.tools .tool')].map((b) => b.id + (b.disabled ? ':off' : ':on')).join() === 'discard:off,validate:off' && document.querySelector('#validate').textContent === 'Send' && !document.querySelector('#fill') && !document.querySelector('#undo')", "the bar is not Cancel + Validate, both off");
      // Ana answered already: no first-visit line, no draft
      await must(p, "!document.querySelector('.fill-hint') && !document.querySelector('.draft-dot')", "a person who answered gets the first-visit line");
    },
  },
  {
    id: "P4-paint", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      // keep a handle on the page's live channel, to replay an announcement in a chosen order
      await p.send("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const ES = window.EventSource; window.__es = []; window.EventSource = class extends ES { constructor(...a) { super(...a); window.__es.push(this); } }; })();" });
      await open(p, base, `/p/${id}`, { me: { id, pid: pids.Farid } });
      // Farid has filled nothing: the line above the bar says what to do (a whole-day poll: no moment)
      await must(p, "document.querySelector('.fill-hint.first strong')?.textContent === 'Tap the dates you can make.' && document.querySelector('.fill-hint.first small')?.textContent === 'Long-press a 2nd date: the whole period at once.'", "no first-visit line for someone who filled nothing");
      // a tap paints one day with the brush, in the draft only: nothing is sent before Validate
      await click(p, '.brush[data-status="2"]');
      await press(p, day("2027-01-13"), 60);
      await must(p, "document.querySelector('.day[data-date=\"2027-01-13\"] .disc').classList.contains('s2')", "the tap is not shown");
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('#validate').textContent === 'Send (1)' && !document.querySelector('#discard').disabled && !!document.querySelector('[data-tab="me"] .draft-dot')`, "the draft is not announced (line, count on Validate, dot on the tab)");
      await sleep(500);
      assert(((await answersOf(base, id, "Farid")).get("2027-01-13") || 0) === 0, "a tap was sent before Validate");
      await sendDraft(p);
      await serverHas(base, id, "Farid", { "2027-01-13": 2 }, "Validate did not save Maybe");
      await must(p, "document.querySelector('.fill-hint.ok strong')?.textContent === 'Your availabilities are sent.' && document.querySelector('#discard').disabled && !document.querySelector('.draft-dot')", "the page does not say the answers are sent");
      // the announcement of our own save can also come AFTER its answer (slow network): the page,
      // already at that version, must not rebuild itself; a newer version is loaded
      await sleep(600);
      const rendersNow = () => p.evaluate("Number(document.documentElement.dataset.renders)");
      const announce = (v) => p.evaluate(`(() => { window.__es.at(-1).dispatchEvent(new MessageEvent("changed", { data: JSON.stringify({ version: ${v} }) })); return true; })()`);
      const own = (await call(base, "GET", `/api/polls/${id}`)).version;
      const r0 = await rendersNow();
      await announce(own);
      await sleep(600);
      assert(r0 === await rendersNow(), "the late announcement of our own save rebuilt the page");
      await announce(own + 1);
      await must(p, `Number(document.documentElement.dataset.renders) > ${r0}`, "an announced newer version was not loaded (the replay does not reach the page)");
      await sleep(300);
      // a horizontal drag paints every day it crosses (Mon 18 → Thu 21)
      await click(p, '.brush[data-status="1"]');
      // the answer of the save is held 300 ms, so the live update of our own save arrives first (as on a
      // slow phone): it must not rebuild the page once more, or a tap right after would lose its button
      const off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}), 300));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Response" }] });
      await drag(p, day("2027-01-18"), day("2027-01-21"));
      await must(p, `${draftLine} === '4 dates not sent yet'`, "the drag did not paint 4 days in the draft");
      const rendered = () => p.evaluate("Number(document.documentElement.dataset.renders)");
      const rBefore = await rendered();
      await click(p, "#validate"); // renders once at once (sending), once when sent
      const started = await p.evaluate(`new Promise((ok) => { const end = Date.now() + 3000; (function f() {
        if (!document.querySelector('.fill-hint.draft') || document.querySelector('.brushbar[aria-busy]')) return ok(true);
        if (Date.now() > end) return ok(false); setTimeout(f, 50); })(); })`);
      if (!started) {
        const why = await p.evaluate(`(() => { const b = document.querySelector('#validate').getBoundingClientRect();
          const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          return JSON.stringify({ at: at && (at.id || at.className || at.tagName), disabled: document.querySelector('#validate').disabled,
            renders: Number(document.documentElement.dataset.renders) - ${rBefore}, box: [b.x, b.y, b.width, b.height], inner: [innerWidth, innerHeight] }); })()`);
        throw new Error(`the tap on Send did not start the send: ${why}`);
      }
      const renders = await rendered();
      assert(renders > 0, "the page does not count its renders (data-renders)");
      await serverHas(base, id, "Farid", { "2027-01-18": 1, "2027-01-19": 1, "2027-01-20": 1, "2027-01-21": 1 }, "a drag did not paint the week");
      await must(p, "document.querySelector('#validate').disabled && !!document.querySelector('.fill-hint.ok')", "the drag was not sent");
      await sleep(1000);
      assert(renders + 1 === await rendered(), "the page was rebuilt after its own save");
      // ... but a change by someone else heard during our save is loaded once the save is answered
      const everyone = (n) => `document.querySelector('[data-tab="all"]').textContent.includes('· ${n}')`;
      await press(p, day("2027-01-25"), 60);
      await click(p, "#validate");
      await call(base, "POST", `/api/polls/${id}/people`, { name: "Zed" });
      await must(p, everyone(7), "a person added during our save never showed up", 5000);
      await p.send("Fetch.disable");
      off();
      // nothing is rebuilt while a finger is down (the tap would lose its button); the change shows on release
      const release = await hold(p, '.brush[data-status="2"]');
      const before = await rendered();
      await call(base, "POST", `/api/polls/${id}/people`, { name: "Yann" });
      await sleep(1000);
      assert(before === await rendered() && await p.evaluate(everyone(7)), "the page was rebuilt under a finger");
      await release();
      await must(p, `document.querySelector('.brush.on')?.dataset.status === '2' && ${everyone(8)}`, "the held tap was lost, or the change never showed after it");
      // tap a start, long-press an end: the whole period (D11)
      await click(p, '.brush[data-status="3"]');
      await press(p, day("2027-02-01"), 60);
      await press(p, day("2027-02-10"), 700);
      await must(p, "document.querySelector('.day[data-date=\"2027-02-05\"] .disc').classList.contains('s3')", "the period is not shown");
      await must(p, `${draftLine} === '10 dates not sent yet'`, "the period is not in the draft");
      await sendDraft(p);
      const exp = {};
      for (let d = 1; d <= 10; d++) exp[`2027-02-${String(d).padStart(2, "0")}`] = 3;
      await serverHas(base, id, "Farid", exp, "the long-press did not paint the period");
      // the eraser takes one day back to blank (impossible)
      await click(p, '.brush[data-status="0"]');
      await press(p, day("2027-02-05"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Farid", { "2027-02-05": 0, "2027-02-04": 3 }, "the eraser did not clear the day");
      await must(p, "document.querySelector('.day[data-date=\"2027-02-05\"] .disc').classList.contains('s0')", "the erased day is not shown blank");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "P5-draft", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      await open(p, base, `/p/${id}`, { me: { id, pid: pids.Farid } });
      const yesOn9 = "Number(document.querySelector('.mode-all .day[data-date=\"2027-01-09\"] .yes-count')?.textContent || 0)";
      await click(p, '[data-tab="all"]');
      const yes0 = await p.evaluate(yesOn9);
      const recap0 = await p.evaluate("document.querySelector('.band-recap').textContent");
      await click(p, '[data-tab="me"]');
      // two days in the draft: the others, the recap and Everyone do not see them yet
      await press(p, day("2027-01-09"), 60);
      await press(p, day("2027-01-11"), 60);
      await must(p, `${draftLine} === '2 dates not sent yet' && document.querySelector('.fill-hint.draft small')?.textContent === 'The others only see your changes once you send them.'`, "the draft line is wrong");
      assert(recap0 === await p.evaluate("document.querySelector('.band-recap').textContent"), "the recap counts a draft");
      await click(p, '[data-tab="all"]');
      assert(yes0 === await p.evaluate(yesOn9), "Everyone counts a draft");
      await click(p, '[data-tab="me"]');
      // someone else saves meanwhile: shown at once, and the draft stays
      await call(base, "POST", `/api/polls/${id}/people`, { name: "Zed" });
      await must(p, tabCount(7), "a change by someone else was not shown during my draft");
      await must(p, `${draftLine} === '2 dates not sent yet' && document.querySelector('.day[data-date=\"2027-01-11\"] .disc').classList.contains('s1')`, "a live update dropped my draft");
      // leaving the page keeps the draft in this browser (owner, 2026-12-21)
      await p.goto(`${base}/`);
      await p.goto(`${base}/p/${id}`);
      await must(p, ready, "the poll did not open again");
      await must(p, `${draftLine} === '2 dates not sent yet' && document.querySelector('.day[data-date=\"2027-01-09\"] .disc').classList.contains('s1')`, "the draft was lost when leaving the page");
      assert(((await answersOf(base, id, "Farid")).get("2027-01-09") || 0) === 0, "leaving the page sent the draft");
      // Cancel drops the whole draft: back to what was sent, nothing to send
      await click(p, "#discard");
      await must(p, "!document.querySelector('.fill-hint.draft') && document.querySelector('#validate').disabled && document.querySelector('#discard').disabled && document.querySelector('.day[data-date=\"2027-01-09\"] .disc').classList.contains('s0')", "Cancel did not drop the draft");
      assert(await p.evaluate(`localStorage.getItem("df.draft.${id}.${pids.Farid}") === null`), "Cancel left the draft in the browser");
      await must(p, "!!document.querySelector('.fill-hint.first')", "after Cancel, the first-visit line is not back");
      // another person on this device has their own draft
      await press(p, day("2027-01-09"), 60);
      await click(p, await byText(p, ".mebar button", "change", "t-change"));
      await click(p, await byText(p, ".chips.names .chip", "Ana", "t-ana"));
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Ana' && !document.querySelector('.fill-hint.draft')", "Farid's draft shows for Ana");
      await click(p, await byText(p, ".mebar button", "change", "t-change2"));
      await click(p, await byText(p, ".chips.names .chip", "Farid", "t-farid"));
      await must(p, `${draftLine} === '1 date not sent yet'`, "Farid's draft did not come back");
      // Validate: now everyone sees it
      await sendDraft(p);
      await serverHas(base, id, "Farid", { "2027-01-09": 1, "2027-01-11": 0 }, "Validate did not send the draft");
      await click(p, '[data-tab="all"]');
      await must(p, `${yesOn9} === ${yes0 + 1}`, "Everyone does not count the sent day");
      await click(p, '[data-tab="me"]');
      // the shot: a draft of 3 days, as the owner's mock-up
      await press(p, day("2027-01-15"), 60);
      await press(p, day("2027-01-16"), 60);
      await click(p, '.brush[data-status="3"]');
      await press(p, day("2027-01-22"), 60);
      await must(p, `${draftLine} === '3 dates not sent yet' && document.querySelector('#validate').textContent === 'Send (3)'`, "the draft for the shot is wrong");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "P6-old-no-draft", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      // an answer saved as "No" by a page from before 2026-12-21: drawn as blank
      await call(base, "POST", `/api/polls/${id}/people/${pids.Farid}/paint`, { status: 4, slots: ["2027-01-12"] });
      await open(p, base, `/p/${id}`, { me: { id, pid: pids.Farid }, lang: "fr" });
      await must(p, "document.querySelector('.day[data-date=\"2027-01-12\"] .disc').classList.contains('s0')", "an old No is not drawn as a blank");
      // Farid has answered (the old No): no first-visit line
      await must(p, "!document.querySelector('.fill-hint')", "someone with an old No gets the first-visit line");
      // in French the travel choice is long: the page still fits the screen (no sideways scroll)
      await must(p, "document.documentElement.scrollWidth <= document.documentElement.clientWidth", "the page is wider than the screen");
      // erasing it changes nothing that shows: nothing to send
      await pick(p, 0);
      await press(p, day("2027-01-12"), 60);
      await must(p, "!document.querySelector('.fill-hint.draft') && document.querySelector('#validate').disabled", "erasing an old No counts as a change");
      // painting over it does; painting a day back as it was sent takes it out of the draft
      await pick(p, 2);
      await press(p, day("2027-01-12"), 60);
      await press(p, day("2027-01-13"), 60);
      await must(p, `${draftLine} === '2 dates pas encore validées' && document.querySelector('#validate').textContent === 'Valider (2)' && document.querySelector('#discard').textContent === 'Annuler'`, "the French draft line or buttons are wrong");
      await pick(p, 0);
      await press(p, day("2027-01-13"), 60);
      await must(p, `${draftLine} === '1 date pas encore validée'`, "a day painted back as sent stays in the draft");
      // during the send (its answer held 1.5 s) the line says it is being sent
      const offFr = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}), 1500));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Response" }] });
      await click(p, "#validate");
      await must(p, `${draftLine} === '1 date pas encore validée' && document.querySelector('.fill-hint.draft small')?.textContent === 'Validation…' && document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'`, "the French line does not say the send is on its way", 1200);
      await must(p, "document.querySelector('#validate').disabled && !document.querySelector('.fill-hint.draft')", "the draft was not sent");
      await p.send("Fetch.disable");
      offFr();
      await serverHas(base, id, "Farid", { "2027-01-12": 2, "2027-01-13": 0 }, "Validate did not replace the old No");
      await must(p, "document.querySelector('.fill-hint.ok strong')?.textContent === 'Vos disponibilités sont validées.' && document.querySelector('.fill-hint.ok small')?.textContent === 'Vous pouvez les changer quand vous voulez, puis valider à nouveau.'", "the French sent line is wrong");
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  {
    id: "P7-rename-remove", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      let prompts = 0;
      const asked = p.dialogs((d) => (d.type === "prompt" ? (prompts++ ? { accept: true, promptText: "Anaïs" } : { accept: false }) : { accept: true }));
      try {
        await open(p, base, `/p/${id}`, { me: { id, pid: pids.Ana } });
        await call(base, "PATCH", `/api/polls/${id}/people/${pids.Ana}`, { travel: "full" });
        await must(p, "document.querySelector('select[name=travel]')?.value === 'full'", "the page did not load my travel time");
        // Rename, then Cancel in the prompt: nothing is sent, nothing changes, no error
        const version = (await call(base, "GET", `/api/polls/${id}`)).version;
        await click(p, await byText(p, ".mebar button", "Rename", "t-rename0"));
        await sleep(500);
        assert(asked.seen.length === 1 && asked.seen[0].type === "prompt", "Rename did not ask for a name");
        assert((await call(base, "GET", `/api/polls/${id}`)).version === version, "cancelling the prompt saved something");
        await must(p, "document.querySelector('.mebar strong')?.textContent === 'Ana'", "cancelling the prompt changed the name");
        assert(await p.evaluate("(() => { const t = document.querySelector('#toast'); return !t || t.hidden || !/Could not save/.test(t.textContent); })()"), "cancelling the prompt showed a save error");
        // Rename in my bar: a prompt with my name; the page sends the name alone, my travel time stays
        await click(p, await byText(p, ".mebar button", "Rename", "t-rename"));
        await must(p, "document.querySelector('.mebar strong')?.textContent === 'Anaïs'", "the new name is not shown");
        assert(asked.seen[1]?.type === "prompt" && asked.seen[1].defaultPrompt === "Ana", "the prompt does not offer the current name");
        const me = (await call(base, "GET", `/api/polls/${id}`)).people.find((x) => x.id === pids.Ana);
        assert(me.name === "Anaïs" && me.travel === "full", `saved as ${JSON.stringify(me)}`);
        // Remove someone from their sheet (Table, their name), after a confirmation naming them
        await click(p, '[data-tab="table"]');
        await click(p, await byText(p, ".grid-table .who-btn", "Emma", "t-emma"));
        await must(p, "document.querySelector('.sheet h3')?.textContent === 'Emma'", "Emma's sheet did not open");
        await click(p, ".sheet .btn.danger");
        await must(p, `${tabCount(5)} && !document.querySelector('.sheet')`, "Emma is still listed");
        assert(asked.seen[2]?.type === "confirm" && asked.seen[2].message.includes("Emma"), "the removal was not confirmed first");
        const names = (await call(base, "GET", `/api/polls/${id}`)).people.map((x) => x.name);
        assert(!names.includes("Emma") && names.length === 5, `server still has ${names}`);
      } finally {
        asked.off();
      }
    },
  },
  {
    id: "P8-no-live", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      // the live channel is refused (429, past the limits of D23): the page must still follow the poll
      const off = p.on("Fetch.requestPaused", (e) => p.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 429, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from('{"error":"too_many_channels"}').toString("base64"),
      }).catch(() => {}));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/events", requestStage: "Request" }] });
      try {
        await open(p, base, `/p/${id}`, { me: { id, pid: pids.Farid } });
        // someone else changes the poll: nothing tells this page...
        await call(base, "POST", `/api/polls/${id}/people`, { name: "Zed" });
        await sleep(500);
        assert(await p.evaluate(tabCount(6)), "the page heard a change without its live channel");
        // ... until our own save is answered with a version 2 ahead: the page loads the poll at once
        await press(p, day("2027-01-13"), 60);
        await sendDraft(p);
        await serverHas(base, id, "Farid", { "2027-01-13": 1 }, "the tap was not saved");
        await must(p, tabCount(7), "a change seen in our save's answer was not loaded", 3000);
        // with nothing at all to tell it, the page asks again every 30 s
        await call(base, "POST", `/api/polls/${id}/people`, { name: "Yann" });
        await must(p, tabCount(8), "the page did not load the change within 35 s without live updates", 35000);
      } finally {
        await p.send("Fetch.disable").catch(() => {});
        off();
      }
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  {
    id: "P9-draft-edges", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      // the days Ana paints below start blank for her, whatever the seed drew
      await call(base, "POST", `/api/polls/${id}/people/${pids.Ana}/paint`, { status: 0, slots: ["2027-01-15", "2027-01-16", "2027-01-17", "2027-01-20", "2027-01-22", "2027-01-23", "2027-01-24", "2027-01-26", "2027-01-27", "2027-01-28", "2027-01-29", "2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02", "2027-03-25"] });
      await open(p, base, `/p/${id}`, { me: { id, pid: pids.Farid } });
      // what this browser keeps for a person's draft, as "date=status" sorted; waits for `want`
      const storedIs = (pid, want, what) => must(p, `JSON.stringify(JSON.parse(localStorage.getItem("df.draft.${id}.${pid}") || "[]").map((e) => e.join("=")).sort()) === ${JSON.stringify(JSON.stringify(want))}`, what, 3000);
      // 1. the send fails: the draft stays, nothing is lost, Validate again sends it
      let off = p.on("Fetch.requestPaused", (e) => p.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from('{"error":"unavailable"}').toString("base64"),
      }).catch(() => {}));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }] });
      await press(p, day("2027-01-13"), 60);
      await press(p, day("2027-01-14"), 60);
      await click(p, "#validate");
      await must(p, "/Could not save/.test(document.querySelector('#toast')?.textContent || '')", "a failed send says nothing");
      await must(p, `${draftLine} === '2 dates not sent yet' && !document.querySelector('#validate').disabled && !document.querySelector('.fill-hint.ok')`, "after a failed send the draft is not kept");
      await storedIs(pids.Farid, ["2027-01-13=1", "2027-01-14=1"], "after a failed send the browser lost the draft");
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Farid", { "2027-01-13": 1, "2027-01-14": 1 }, "Validate again did not send the draft");
      // 2. painting while the send is on its way (its answer held 5 s): the new paint stays in the draft
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}), 5000));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Response" }] });
      await pick(p, 2);
      await press(p, day("2027-01-20"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true' && document.querySelector('#validate').disabled && document.querySelector('#discard').disabled", "the bar does not say it is sending (aria-busy, both buttons off)");
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.fill-hint.draft small')?.textContent === 'Sending…'`, "the line does not say the send is on its way", 1000);
      await pick(p, 3);
      await press(p, day("2027-01-20"), 60);
      await press(p, day("2027-01-21"), 60);
      await serverHas(base, id, "Farid", { "2027-01-20": 2 }, "the held send did not arrive");
      await must(p, "!!document.querySelector('.brushbar') && !document.querySelector('.brushbar[aria-busy]')", "the held send did not finish on the page");
      await must(p, `${draftLine} === '2 dates not sent yet' && document.querySelector('.day[data-date="2027-01-20"] .disc').classList.contains('s3')`, "a day painted again during the send was lost (it shows what was sent)");
      await must(p, "document.querySelector('.fill-hint.draft small')?.textContent === 'The others only see your changes once you send them.'", "once the send is answered, the line still says it is on its way");
      await storedIs(pids.Farid, ["2027-01-20=3", "2027-01-21=3"], "the browser lost what was painted during the send");
      // 3. another person picked during the send: the send does not touch their draft
      await click(p, "#validate");
      await click(p, await byText(p, ".mebar button", "change", "t-change"));
      await click(p, await byText(p, ".chips.names .chip", "Ana", "t-ana"));
      await pick(p, 3);
      await press(p, day("2027-01-20"), 60);
      // Ana's paint is in while Farid's send is still on its way (Validate stays off during a send)
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'`, "Ana painted after Farid's send was answered: the case proves nothing", 2000);
      await serverHas(base, id, "Farid", { "2027-01-20": 3, "2027-01-21": 3 }, "Farid's second send did not arrive");
      await must(p, "!!document.querySelector('.brushbar') && !document.querySelector('.brushbar[aria-busy]')", "the send did not finish on the page");
      await must(p, `document.querySelector('.mebar strong')?.textContent === 'Ana' && ${draftLine} === '1 date not sent yet'`, "Farid's send dropped Ana's draft");
      await storedIs(pids.Ana, ["2027-01-20=3"], "Ana's draft in the browser changed");
      await p.send("Fetch.disable");
      off();
      // 4. a draft day the server already holds (sent from another device) leaves the draft
      await call(base, "POST", `/api/polls/${id}/people/${pids.Ana}/paint`, { status: 3, slots: ["2027-01-20"] });
      await must(p, "!document.querySelector('.fill-hint.draft') && document.querySelector('#validate').disabled", "a draft day the server already holds stays in the draft");
      await storedIs(pids.Ana, [], "the browser keeps a draft day the server holds");
      // 5. a draft day that leaves the poll (its end moved earlier) leaves the draft
      await pick(p, 1);
      await press(p, day("2027-01-27"), 60);
      await press(p, day("2027-03-25"), 60);
      await must(p, `${draftLine} === '2 dates not sent yet'`, "the draft is not 2 days");
      await call(base, "PATCH", `/api/polls/${id}`, { end: "2027-02-28" });
      await must(p, `${draftLine} === '1 date not sent yet'`, "a day that left the poll stays in the draft");
      await storedIs(pids.Ana, ["2027-01-27=1"], "the browser keeps a day that left the poll");
      await sendDraft(p);
      // 6. during a send, a day painted back to what it was before: a change (Maybe sent, then erased)
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}), 3000));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Response" }] });
      await pick(p, 2);
      await press(p, day("2027-01-22"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await pick(p, 0);
      await press(p, day("2027-01-22"), 60);
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'`, "erasing a day that is being sent is not a change", 2000);
      await serverHas(base, id, "Ana", { "2027-01-22": 2 }, "the held send did not arrive");
      await must(p, "!!document.querySelector('.brushbar') && !document.querySelector('.brushbar[aria-busy]')", "the held send did not finish on the page");
      await must(p, `${draftLine} === '1 date not sent yet' && !document.querySelector('.day[data-date="2027-01-22"] .disc').classList.contains('s2')`, "the day erased during the send went back to Maybe");
      await storedIs(pids.Ana, ["2027-01-22=0"], "the browser lost the day erased during the send");
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-22": 0 }, "the erased day was not sent");
      // 7. the send fails: a day painted again with what is being sent comes back into the draft, a day
      // painted with something else during the send keeps that new status
      const failLate = () => {
        const stopIt = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.fulfillRequest", {
          requestId: e.requestId, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from('{"error":"unavailable"}').toString("base64"),
        }).catch(() => {}), 3000));
        return p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }] }).then(() => stopIt);
      };
      off = await failLate();
      await pick(p, 2);
      await press(p, day("2027-01-23"), 60);
      await press(p, day("2027-01-24"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await press(p, day("2027-01-23"), 60);
      await pick(p, 3);
      await press(p, day("2027-01-24"), 60);
      await must(p, "/Could not save/.test(document.querySelector('#toast')?.textContent || '') && !document.querySelector('.brushbar[aria-busy]')", "the failed send did not finish");
      await must(p, `${draftLine} === '2 dates not sent yet' && document.querySelector('.day[data-date="2027-01-23"] .disc').classList.contains('s2')`, "a day not sent left the draft");
      await must(p, `document.querySelector('.day[data-date="2027-01-24"] .disc').classList.contains('s3')`, "a day painted again during a failed send went back to what was sent");
      await storedIs(pids.Ana, ["2027-01-23=2", "2027-01-24=3"], "the browser lost a day that was not sent");
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-23": 2, "2027-01-24": 3 }, "the days were not sent again");
      // 8. the send fails after the sender re-tapped the day and another person was picked: the day
      // comes back into the sender's draft, kept in the browser
      off = await failLate();
      await pick(p, 2);
      await press(p, day("2027-01-26"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await press(p, day("2027-01-26"), 60);
      await click(p, await byText(p, ".mebar button", "change", "t-change-8"));
      await click(p, await byText(p, ".chips.names .chip", "Farid", "t-farid-8"));
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Farid' && document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "Farid was picked after Ana's send was answered: the case proves nothing", 2000);
      await must(p, "/Could not save/.test(document.querySelector('#toast')?.textContent || '') && !document.querySelector('.brushbar[aria-busy]')", "the failed send did not finish");
      await storedIs(pids.Ana, ["2027-01-26=2"], "Ana's day that was not sent is lost once another person is picked");
      await p.send("Fetch.disable");
      off();
      await click(p, await byText(p, ".mebar button", "change", "t-change-8b"));
      await click(p, await byText(p, ".chips.names .chip", "Ana", "t-ana-8"));
      await must(p, `document.querySelector('.mebar strong')?.textContent === 'Ana' && ${draftLine} === '1 date not sent yet'`, "Ana's draft does not show the day that was not sent");
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-26": 2 }, "Ana's day was not sent again");
      // 9. the page is left while a send is on its way: its answer draws nothing over the new page, a day
      // it delivered leaves the browser, a day painted again with something else during it stays there
      let released;
      const answered = new Promise((ok) => (released = ok));
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}).then(released), 2500));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Response" }] });
      await pick(p, 2);
      await press(p, day("2027-01-28"), 60);
      await press(p, day("2027-02-02"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await pick(p, 3);
      await press(p, day("2027-02-02"), 60);
      await storedIs(pids.Ana, ["2027-01-28=2", "2027-02-02=3"], "the day painted again during the send is not in the browser");
      await click(p, ".brand");
      await must(p, "document.documentElement.dataset.view === 'home' && location.pathname === '/' && !document.querySelector('.brushbar')", "the logo did not lead home");
      await serverHas(base, id, "Ana", { "2027-01-28": 2, "2027-02-02": 2 }, "the send did not arrive after the page was left");
      await answered; // the held answer reaches the page that was left
      await storedIs(pids.Ana, ["2027-02-02=3"], "the browser after the send of a page left: a delivered day stays as not sent, or a day painted again during it is lost");
      await sleep(800);
      await must(p, "document.documentElement.dataset.view === 'home' && !document.querySelector('.brushbar') && !document.querySelector('.calendar, .day')", "the answer of a send drew the poll over the home page", 500);
      await p.send("Fetch.disable");
      off();
      await p.evaluate(`history.pushState(null, "", "/p/${id}"); dispatchEvent(new PopStateEvent("popstate"))`);
      await must(p, `document.querySelector('.mebar strong')?.textContent === 'Ana' && ${draftLine} === '1 date not sent yet' && document.querySelector('.day[data-date="2027-01-28"] .disc').classList.contains('s2') && document.querySelector('.day[data-date="2027-02-02"] .disc').classList.contains('s3')`, "back on the poll, the day sent while away is not shown as sent, or the day painted again is not in the draft");
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-02-02": 3 }, "the day painted again during the send was not sent");
      // 9b. the same page left, and its send fails: nothing is said on the home page; back on the poll the
      // day is still in the draft (then Cancel: the server keeps 28 Jan as Maybe)
      let failedF;
      const failedOnHome = new Promise((ok) => (failedF = ok));
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from('{"error":"unavailable"}').toString("base64"),
      }).catch(() => {}).then(failedF), 2000));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }] });
      await pick(p, 3);
      await press(p, day("2027-01-28"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await p.evaluate("document.querySelector('#toast').textContent = ''");
      await click(p, ".brand");
      await must(p, "document.documentElement.dataset.view === 'home' && !document.querySelector('.brushbar')", "the logo did not lead home");
      await failedOnHome;
      await sleep(800);
      await must(p, "document.documentElement.dataset.view === 'home' && !/Could not save/.test(document.querySelector('#toast').textContent)", "the failed send of the page that was left said so on the home page", 300);
      await p.send("Fetch.disable");
      off();
      await storedIs(pids.Ana, ["2027-01-28=3"], "the failed send of the page that was left lost its day");
      await p.evaluate(`history.pushState(null, "", "/p/${id}"); dispatchEvent(new PopStateEvent("popstate"))`);
      await must(p, `document.querySelector('.mebar strong')?.textContent === 'Ana' && ${draftLine} === '1 date not sent yet' && !document.querySelector('#validate').disabled`, "back on the poll, the day the failed send did not deliver is not in the draft");
      await click(p, "#discard");
      await must(p, "!document.querySelector('.fill-hint.draft') && document.querySelector('.day[data-date=\"2027-01-28\"] .disc').classList.contains('s2')", "Cancel did not drop the draft");
      // 10. left and opened again during a send: a day painted on the new page stays in the browser, and
      // the answer of the old page says nothing on it
      const leaveAndBack = async () => {
        await click(p, ".brand");
        await must(p, "document.documentElement.dataset.view === 'home'", "the logo did not lead home");
        await p.evaluate("history.back()");
        await must(p, "document.documentElement.dataset.view === 'poll' && document.querySelector('.mebar strong')?.textContent === 'Ana' && !!document.querySelector('.brushbar')", "Back did not open the poll again");
      };
      let releasedB;
      const answeredB = new Promise((ok) => (releasedB = ok));
      // held before it reaches the server, so the page opened again reads 15 Jan still blank
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}).then(releasedB), 2500));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }] });
      await pick(p, 2);
      await press(p, day("2027-01-15"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await p.evaluate("(() => { const ES = window.EventSource; window.__es = []; window.EventSource = class extends ES { constructor(...a) { super(...a); window.__es.push(this); } }; })()");
      await leaveAndBack();
      // no live update on the page open now: what the send delivered must show without one
      await must(p, "window.__es.length === 1", "the poll opened again has no live channel to close");
      await p.evaluate("window.__es.forEach((e) => e.close())");
      await p.evaluate("document.querySelector('#toast').textContent = ''");
      await pick(p, 1);
      await press(p, day("2027-01-16"), 60);
      await must(p, `document.querySelector('.day[data-date="2027-01-15"] .disc').classList.contains('s2') && ${draftLine} === '2 dates not sent yet'`, "the day being sent is not in the draft of the page opened again");
      await answeredB;
      await serverHas(base, id, "Ana", { "2027-01-15": 2 }, "the held send did not arrive");
      await sleep(800);
      await storedIs(pids.Ana, ["2027-01-16=1"], "the answer of the page that was left overwrote the draft of the page open now");
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.day[data-date="2027-01-15"] .disc').classList.contains('s2')`, "the new page does not show the day sent (without live updates) and the day not sent yet", 500);
      await must(p, "!/Sent/.test(document.querySelector('#toast').textContent)", "the page that was left said Sent on the page open now", 300);
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-15": 2, "2027-01-16": 1 }, "the days were not sent");
      await p.evaluate(`history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate")); history.pushState(null, "", "/p/${id}"); dispatchEvent(new PopStateEvent("popstate"))`);
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Ana' && !!document.querySelector('.brushbar')", "the poll did not open again (live updates back)");
      // 11. the same, and the send fails after the day was re-tapped with what was being sent: the page
      // open now takes the day back
      off = await failLate();
      await pick(p, 2);
      await press(p, day("2027-01-17"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await press(p, day("2027-01-17"), 60);
      await leaveAndBack();
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.day[data-date="2027-01-17"] .disc').classList.contains('s2')`, "the day being sent is not in the draft of the page open now", 1500);
      await storedIs(pids.Ana, ["2027-01-17=2"], "the page open now dropped the day being sent from the browser");
      await must(p, `/Could not save/.test(document.querySelector('#toast')?.textContent || '') && ${draftLine} === '1 date not sent yet'`, "the day a send of the page that was left did not deliver is not back in the draft");
      await storedIs(pids.Ana, ["2027-01-17=2"], "the browser lost the day that was not sent");
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-17": 2 }, "the day was not sent again");
      // 12. left before the poll came: no live channel stays open, nothing of the poll shows on home
      await click(p, ".brand");
      await p.evaluate("window.__es = []");
      let releasedC;
      const answeredC = new Promise((ok) => (releasedC = ok));
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}).then(releasedC), 1500));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: `*/api/polls/${id}`, requestStage: "Response" }] });
      await p.evaluate(`history.pushState(null, "", "/p/${id}"); dispatchEvent(new PopStateEvent("popstate"))`);
      await sleep(200); // the poll is on its way (its answer is held): the page draws nothing yet
      await p.evaluate(`history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate"))`);
      await answeredC;
      await sleep(800);
      const leftState = await p.evaluate("JSON.stringify({ view: document.documentElement.dataset.view, title: document.title, es: window.__es.map((e) => e.readyState) })");
      assert(leftState === JSON.stringify({ view: "home", title: "datefinder", es: [] }), `a poll left before it came opened its live channel or named itself on home: ${leftState}`);
      await p.send("Fetch.disable");
      off();
      await p.evaluate(`history.pushState(null, "", "/p/${id}"); dispatchEvent(new PopStateEvent("popstate"))`);
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Ana' && !document.querySelector('.fill-hint.draft')", "the poll did not open again");
      // 13. the send of a left page fails while the poll, opened again, is still loading: the draft is kept
      let releasedD;
      const loadedD = new Promise((ok) => (releasedD = ok));
      off = p.on("Fetch.requestPaused", (e) => {
        if (e.request.method === "GET") {
          setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}).then(releasedD), 3500);
        } else {
          setTimeout(() => p.send("Fetch.fulfillRequest", {
            requestId: e.requestId, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
            body: Buffer.from('{"error":"unavailable"}').toString("base64"),
          }).catch(() => {}), 2000);
        }
      });
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }, { urlPattern: `*/api/polls/${id}`, requestStage: "Response" }] });
      await p.evaluate("document.querySelector('#toast').textContent = ''");
      await pick(p, 2);
      await press(p, day("2027-01-29"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await pick(p, 3);
      await press(p, day("2027-01-30"), 60);
      await click(p, ".brand");
      await must(p, "document.documentElement.dataset.view === 'home'", "the logo did not lead home");
      await p.evaluate("history.back()");
      await must(p, "/Could not save/.test(document.querySelector('#toast')?.textContent || '') && !document.querySelector('.brushbar')", "the send did not fail while the poll was loading: the case proves nothing", 4000);
      await storedIs(pids.Ana, ["2027-01-29=2", "2027-01-30=3"], "a failed send while the poll was loading wiped the draft in the browser");
      await loadedD;
      await must(p, `document.querySelector('.mebar strong')?.textContent === 'Ana' && ${draftLine} === '2 dates not sent yet'`, "once loaded, the poll does not show the draft that was not sent");
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-29": 2, "2027-01-30": 3 }, "the draft was not sent");
      // 13b. the poll opened again is read by the server BEFORE the send of the page left lands, and its
      // answer comes AFTER that send's: the day still shows as sent once the poll is drawn, with no
      // other change to bring it (then 29 Jan back to Maybe)
      let gets = 0;
      let releasedG;
      const loadedG = new Promise((ok) => (releasedG = ok));
      off = p.on("Fetch.requestPaused", (e) => {
        if (e.request.method === "GET") {
          if (gets++) p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {});
          else setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}).then(releasedG), 3000);
        } else {
          setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}), 1200);
        }
      });
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }, { urlPattern: `*/api/polls/${id}`, requestStage: "Response" }] });
      await pick(p, 3);
      await press(p, day("2027-01-29"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await click(p, ".brand");
      await must(p, "document.documentElement.dataset.view === 'home'", "the logo did not lead home");
      await p.evaluate("history.back()");
      await serverHas(base, id, "Ana", { "2027-01-29": 3 }, "the send of the page left did not arrive");
      await must(p, "!document.querySelector('.brushbar')", "the poll was drawn before the send landed: the case proves nothing", 300);
      await loadedG;
      await must(p, `document.querySelector('.mebar strong')?.textContent === 'Ana' && !document.querySelector('.fill-hint.draft') && document.querySelector('.day[data-date="2027-01-29"] .disc').classList.contains('s3')`, "the poll read before the send landed shows the day sent as blank", 3000);
      await p.send("Fetch.disable");
      off();
      await pick(p, 2);
      await press(p, day("2027-01-29"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-29": 2 }, "29 Jan did not go back to Maybe");
      // 14. while the send of a left page is on its way, the poll opened again sends nothing (Send and
      // Cancel off) and compares its paints with what is on its way; once it is answered, Send is back
      let releasedE;
      const answeredE = new Promise((ok) => (releasedE = ok));
      off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}).then(releasedE), 4000));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }] });
      await pick(p, 2);
      await press(p, day("2027-01-31"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await leaveAndBack();
      await pick(p, 0);
      await press(p, day("2027-01-31"), 60);
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.brushbar').getAttribute('aria-busy') === 'true' && document.querySelector('#validate').disabled && document.querySelector('#discard').disabled`, "the poll opened again can send while the send of the page left is on its way, or lost the erase", 1500);
      // someone else answers meanwhile: the poll is read again while the server still has 31 Jan blank
      const r14 = await p.evaluate("Number(document.documentElement.dataset.renders)");
      await call(base, "POST", `/api/polls/${id}/people/${pids.Bastien}/paint`, { status: 1, slots: ["2027-02-15"] });
      await must(p, `Number(document.documentElement.dataset.renders) > ${r14}`, "the change of someone else did not reach the page");
      await must(p, `${draftLine} === '1 date not sent yet'`, "a reload during the send dropped the erase of the day being sent", 300);
      await answeredE;
      await serverHas(base, id, "Ana", { "2027-01-31": 2 }, "the send of the page left did not arrive");
      await must(p, `!document.querySelector('.brushbar[aria-busy]') && !document.querySelector('#validate').disabled && ${draftLine} === '1 date not sent yet'`, "once the send of the page left is answered, Send is not back");
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-01-31": 0 }, "the erase was not sent");
      // 15. a send that never answers: the poll opened again and a person switch keep its day in the
      // browser (a tab closed meanwhile loses nothing), and after the write time limit Send is back
      const held = [];
      off = p.on("Fetch.requestPaused", (e) => held.push(e.requestId));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/paint", requestStage: "Request" }] });
      await pick(p, 2);
      await press(p, day("2027-02-01"), 60);
      await click(p, "#validate");
      await must(p, "document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'", "the send did not start");
      await leaveAndBack();
      await storedIs(pids.Ana, ["2027-02-01=2"], "the poll opened again dropped the day being sent from the browser");
      await click(p, await byText(p, ".mebar button", "change", "t-change-15"));
      await click(p, await byText(p, ".chips.names .chip", "Farid", "t-farid-15"));
      await click(p, await byText(p, ".mebar button", "change", "t-change-15b"));
      await click(p, await byText(p, ".chips.names .chip", "Ana", "t-ana-15"));
      await storedIs(pids.Ana, ["2027-02-01=2"], "a person switch dropped the day being sent from the browser");
      await must(p, `${draftLine} === '1 date not sent yet' && document.querySelector('.brushbar').getAttribute('aria-busy') === 'true'`, "the day being sent is not shown as not sent yet");
      await must(p, `/Could not save/.test(document.querySelector('#toast')?.textContent || '') && !document.querySelector('.brushbar[aria-busy]') && !document.querySelector('#validate').disabled && ${draftLine} === '1 date not sent yet'`, "a send that never answers keeps Send off", 25000);
      for (const requestId of held) await p.send("Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => {});
      await p.send("Fetch.disable");
      off();
      await sendDraft(p);
      await serverHas(base, id, "Ana", { "2027-02-01": 2 }, "the day was not sent again");
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  // ---------- the group (BRIEF D12, D13) ----------
  {
    id: "G1-everyone", path: "/", dark: true, mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await click(p, '[data-tab="all"]');
      await must(p, "document.querySelectorAll('.mode-all .win-day').length >= 3 && document.querySelectorAll('.recap li').length === 5", "the best windows are not marked");
      // Farid has filled nothing: he is named apart, not counted as impossible everywhere
      await must(p, "document.querySelector('.band-recap .waiting')?.textContent === 'Not filled yet: Farid'", "the recap does not name who has not answered");
      await must(p, "[...document.querySelectorAll('.legend li')].map((l) => l.textContent).join('|') === \"Available|Maybe|If needed|Blank = can't make it\"", "the legend does not say that a blank is impossible");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "G2-day-detail", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await click(p, '[data-tab="all"]');
      // a day some can make and some left blank: who answered and left it blank is under Can't,
      // who has not answered at all (Farid) is apart
      const mixed = await p.evaluate("[...document.querySelectorAll('.mode-all .day.on')].find((d) => d.querySelector('.no-dot') && d.querySelector('.yes-count'))?.dataset.date");
      assert(mixed, "no day on Everyone with both people free and people who can't");
      await click(p, `.mode-all .day.on[data-date="${mixed}"]`);
      await must(p, "!!document.querySelector('.sheet .who-line')", "the day detail did not open");
      const mixedLines = await p.evaluate("[...document.querySelectorAll('.sheet .who-line')].map((l) => l.textContent)");
      assert(mixedLines.some((l) => /^Can't · \d/.test(l) && !l.includes("Farid")), `a blank left by someone who answered is not under Can't: ${JSON.stringify(mixedLines)}`);
      assert(mixedLines.includes("Not filled yet · 1 Farid"), `the not-answered line is not Farid alone: ${JSON.stringify(mixedLines)}`);
      await click(p, ".sheet .x");
      await must(p, "!document.querySelector('.sheet')", "the day detail did not close");
      await click(p, '.mode-all .day.on[data-date="2027-01-09"]');
      await must(p, "/Sat 9 Jan/.test(document.querySelector('.sheet h3')?.textContent || '') && /Farid/.test(document.querySelector('.sheet').textContent)", "the day detail does not list who is free and who did not answer");
      // who has not answered is apart from who cannot
      const lines = await p.evaluate("[...document.querySelectorAll('.sheet .who-line')].map((l) => l.textContent)");
      assert(lines.includes("Not filled yet · 1 Farid"), `no "not answered" line for Farid: ${JSON.stringify(lines)}`);
      assert(lines.every((l) => !/^Can't/.test(l) || !l.includes("Farid")), `Farid is counted as impossible: ${JSON.stringify(lines)}`);
    },
  },
  {
    id: "G3-window-detail", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      // a window where some can't: its detail names them under Can't, as many as its chip says
      const idx = await p.evaluate("[...document.querySelectorAll('.recap .win')].findIndex((w) => w.querySelector('.n.s4'))");
      assert(idx >= 0, "no window in the recap with people who can't");
      const n = await p.evaluate(`document.querySelectorAll('.recap .win')[${idx}].querySelector('.n.s4').textContent.replace(/[^0-9]/g, '')`);
      await p.evaluate(`document.querySelectorAll('.recap .win')[${idx}].click()`);
      await must(p, "!!document.querySelector('.sheet .who-line')", "the window detail did not open");
      const lines = await p.evaluate("[...document.querySelectorAll('.sheet .who-line')].map((l) => l.textContent)");
      assert(lines.some((l) => l.startsWith(`Can't · ${n} `)), `the window detail does not list the ${n} who can't: ${JSON.stringify(lines)}`);
      await click(p, ".sheet .x");
      await must(p, "!document.querySelector('.sheet')", "the window detail did not close");
      const first = await p.evaluate("document.querySelector('.win.first .when').textContent");
      await click(p, ".win.first");
      await must(p, `document.querySelector('.sheet h3')?.textContent === ${JSON.stringify(first)}`, "the window detail did not open");
    },
  },
  {
    id: "G4-table", path: "/", dark: true, mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await click(p, '[data-tab="table"]');
      await must(p, "document.querySelectorAll('.grid-table tbody tr').length === 6 && document.querySelectorAll('.grid-table thead th').length === 85", "the table is not 6 people x 84 days");
      // Farid filled nothing: his row (only his) is marked as not answered
      await must(p, "[...document.querySelectorAll('.grid-table tbody tr.waiting')].map((r) => r.querySelector('.who-btn').textContent).join() === 'Farid'", "the not-answered row is not Farid's alone");
      await must(p, "document.querySelector('.grid-table tbody tr.waiting .who-btn')?.title === 'Not filled yet'", "Farid's name does not say he has not answered");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "G5-fill-as-other", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await click(p, '[data-tab="table"]');
      await click(p, ".grid-table tbody tr:nth-child(3) .who-btn");
      await must(p, "/Chloé/.test(document.querySelector('.sheet h3')?.textContent || '')", "the person sheet did not open");
      // "Fill as Chloé": this device now paints Chloé's answers
      const target = "2027-01-05";
      const was = (await answersOf(base, id, "Chloé")).get(target) || 0;
      const status = [1, 2, 3].find((v) => v !== was);
      await click(p, ".sheet .btn.primary");
      await must(p, "document.querySelector('.mebar strong')?.textContent === 'Chloé' && !!document.querySelector('.brushbar')", "Fill as did not make this device Chloé");
      await click(p, `.brush[data-status="${status}"]`);
      await press(p, day(target), 60);
      await sendDraft(p);
      await serverHas(base, id, "Chloé", { [target]: status }, "the tap did not paint Chloé's answers");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "G6-empty-poll", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await call(base, "POST", "/api/polls", { ...TRIP, title: "Nobody yet", description: "" });
      // two people joined but filled nothing yet: nobody has answered, so nothing is impossible yet
      await call(base, "POST", `/api/polls/${id}/people`, { name: "Ana" });
      await call(base, "POST", `/api/polls/${id}/people`, { name: "Bo" });
      await open(p, base, `/p/${id}`);
      await must(p, "/Nobody has filled yet/.test(document.querySelector('.band-recap').textContent)", "an empty poll should say there is no answer yet");
      await click(p, '[data-tab="all"]');
      await must(p, "(() => { const d = [...document.querySelectorAll('.mode-all .day.on .disc')]; return d.length === 84 && d.every((x) => x.classList.contains('s0') && !x.style.background) && !document.querySelector('.no-dot'); })()",
        "before anyone answers, Everyone paints days (impossible) instead of hatching them");
      await click(p, '[data-tab="me"]');
      await must(p, "document.querySelectorAll('.chips.names .chip').length === 2", "the picker does not offer the two names");
    },
  },
  {
    id: "G7-live", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      await click(p, '[data-tab="all"]');
      await must(p, "!!document.querySelector('.mode-all')", "everyone view");
      // someone else fills from another device: this page updates by itself (server push, D7c)
      await call(base, "POST", `/api/polls/${id}/people/${pids.Farid}/paint`, { status: 1, fill: {} });
      await must(p, "document.querySelector('.day[data-date=\"2027-02-17\"] .yes-count')?.textContent >= '1'", "the page did not update without a reload", 8000);
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  {
    id: "G8-travel-no", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      // 2 days with a full travel day (D13): Ana can come on 3–4 March only and leaves every other day
      // blank (impossible), so she cannot travel on the 2nd: the best window is impossible for her,
      // and its detail says it is because of travel
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Weekend at the lake", description: "", kind: "days", length: 2, precision: "day", start: "2027-03-01", end: "2027-03-07", weekdays: "1111111", travel: "full",
      });
      const add = async (name, fills) => {
        const { id: pid } = await call(base, "POST", `/api/polls/${id}/people`, { name });
        for (const [status, slots] of fills) await call(base, "POST", `/api/polls/${id}/people/${pid}/paint`, { status, slots });
      };
      await add("Ana", [[1, ["2027-03-03", "2027-03-04"]]]);
      await add("Bo", [[1, ["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05", "2027-03-06", "2027-03-07"]]]);
      await add("Cy", [[2, ["2027-03-01", "2027-03-06", "2027-03-07"]], [1, ["2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05"]]]);
      await open(p, base, `/p/${id}`);
      const first = await p.evaluate("document.querySelector('.win.first .when').textContent");
      await click(p, ".win.first");
      await must(p, `document.querySelector('.sheet h3')?.textContent === ${JSON.stringify(first)}`, "the window detail did not open");
      // only 3–4 March has a travel day impossible: the first window is that one
      await must(p, "[...document.querySelectorAll('.sheet p.muted')].some((e) => e.textContent === 'Travel day impossible for Ana')", "the impossible travel day is not named");
    },
  },

  // ---------- parts of the day (BRIEF D5) ----------
  {
    id: "G9-window-stretch", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      // 2 days wanted; both are free 12-15 Jan, Bo cannot on the 11th or the 16th
      const { id } = await call(base, "POST", "/api/polls", { title: "Weekend away", kind: "days", length: 2, precision: "day", start: "2027-01-04", end: "2027-01-31", weekdays: "1111111", travel: "none" });
      const { id: a } = await call(base, "POST", `/api/polls/${id}/people`, { name: "Ana" });
      const { id: b } = await call(base, "POST", `/api/polls/${id}/people`, { name: "Bo" });
      const free = ["2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15"];
      await call(base, "POST", `/api/polls/${id}/people/${a}/paint`, { status: 1, slots: [...free, "2027-01-16"] });
      await call(base, "POST", `/api/polls/${id}/people/${a}/paint`, { status: 2, slots: ["2027-01-11"] });
      await call(base, "POST", `/api/polls/${id}/people/${b}/paint`, { status: 1, slots: free });
      // an answer saved as "No" before 2026-12-21 (no such brush any more) still counts as impossible
      await call(base, "POST", `/api/polls/${id}/people/${b}/paint`, { status: 4, slots: ["2027-01-16"] });
      await open(p, base, `/p/${id}`);
      await click(p, ".win.first");
      await must(p, "/Tue 12 Jan/.test(document.querySelector('.sheet h3')?.textContent || '')", "the best window is not 12-13 Jan");
      await must(p, "/Can stretch to 4 days for all 2 \\(Tue 12 Jan → Fri 15 Jan\\)/.test(document.querySelector('.sheet .extend')?.textContent || '')", "the window detail does not say how far it can stretch");
      await must(p, "[...document.querySelectorAll('.sheet p.muted')].some((e) => /Sat 16 Jan: Bo cannot/.test(e.textContent)) && [...document.querySelectorAll('.sheet p.muted')].some((e) => /Mon 11 Jan: Bo cannot/.test(e.textContent))", "the window detail does not say who drops out on each side");
    },
  },
  {
    id: "D1-parts", path: "/", dark: true, mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Team dinner", description: "", kind: "moment", precision: "quarter", parts: "aen", start: "2027-01-04", end: "2027-01-31", weekdays: "1111111",
      });
      const { id: a } = await call(base, "POST", `/api/polls/${id}/people`, { name: "Ana" });
      await call(base, "POST", `/api/polls/${id}/people/${a}/paint`, { status: 1, fill: { parts: "e" } });
      const { id: b } = await call(base, "POST", `/api/polls/${id}/people`, { name: "Bo" });
      await open(p, base, `/p/${id}`, { me: { id, pid: b } });
      // Bo has filled nothing: the line above the bar says to pick a moment first
      await must(p, "document.querySelector('.fill-hint.first strong')?.textContent === 'Pick a moment, then tap the dates you can make.'", "no first-visit line on a moment poll");
      // the header says which moments are asked; the legend says which band is which
      await must(p, "document.querySelector('.poll-head .asks')?.textContent === \"Moments offered: the afternoon, the evening and the night\"", "the header does not say which moments are asked");
      await must(p, "document.querySelector('.bands-legend')?.textContent === 'Each day, top to bottom: afternoon, evening, night'", "the band legend is missing or wrong");
      // a tap paints the whole day (all its moments)
      await must(p, "/Moment: Whole day/.test(document.querySelector('#moment')?.textContent || '')", "the moment button does not say the whole day");
      await press(p, day("2027-01-12"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-12:a": 1, "2027-01-12:e": 1, "2027-01-12:n": 1 }, "a tap did not paint every part");
      // the Moment button offers the whole day and only the poll's moments
      await click(p, "#moment");
      await must(p, "[...document.querySelectorAll('.sheet .opt')].map((o) => o.id).join() === 'moment-all,moment-a,moment-e,moment-n'", "the moment sheet does not offer the poll's moments");
      await click(p, "#moment-n");
      await must(p, "!document.querySelector('.sheet') && /Moment: Night/.test(document.querySelector('#moment').textContent)", "picking Night did not close the sheet and show it on the button");
      // opened again, the sheet tells assistive tech which moment is picked
      await click(p, "#moment");
      await must(p, "document.querySelector('#moment-n')?.getAttribute('aria-pressed') === 'true' && ['moment-all', 'moment-a', 'moment-e'].every((i) => document.getElementById(i)?.getAttribute('aria-pressed') === 'false')", "the picked moment is not pressed for assistive tech");
      await click(p, "#moment-n");
      await must(p, "!document.querySelector('.sheet')", "picking Night again did not close the sheet");
      await must(p, "document.querySelector('.bands-legend')?.textContent === 'You are filling only: Night (bottom band)'", "the legend does not say which band is filled");
      await must(p, "(() => { const b = document.querySelectorAll('.day[data-date=\"2027-01-13\"] .band-part'); return b[0].classList.contains('dim') && b[1].classList.contains('dim') && !b[2].classList.contains('dim'); })()", "the other moments are not dimmed");
      // a tap anywhere on the day (here its top, the afternoon band) paints only the night
      await click(p, '.brush[data-status="3"]');
      await press(p, day("2027-01-14"), 60, 0.15);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-14:n": 3, "2027-01-14:a": 0, "2027-01-14:e": 0 }, "with Night picked, a tap did not paint only the night");
      // a period (tap a start, long-press an end): only the nights
      await press(p, day("2027-01-19"), 60);
      await press(p, day("2027-01-21"), 700);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-19:n": 3, "2027-01-20:n": 3, "2027-01-21:n": 3, "2027-01-20:a": 0, "2027-01-20:e": 0, "2027-01-21:a": 0 }, "the long-press with Night picked did not paint only the nights");
      // back to the whole day: a tap paints every moment again
      await click(p, "#moment");
      await click(p, "#moment-all");
      await click(p, '.brush[data-status="1"]');
      await press(p, day("2027-01-26"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-26:a": 1, "2027-01-26:e": 1, "2027-01-26:n": 1 }, "back on the whole day, a tap did not paint every moment");
      // the screenshot shows Night picked
      await click(p, "#moment");
      await click(p, "#moment-n");
      // the number of a day in parts reads on its blank bands (ink with a halo, not white as on a filled day)
      await must(p, "getComputedStyle(document.querySelector('.day[data-date=\"2027-01-20\"] .num')).color !== 'rgb(255, 255, 255)'", "the day number is white over blank parts");
      await must(p, "[...document.querySelectorAll('.bands-legend .mini i')].map((i) => i.className).join() === 's0 dim,s0 dim,s1'", "the legend's small disc does not light only the night");
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "D2-parts-everyone", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Team dinner", description: "", kind: "moment", precision: "quarter", parts: "aen", start: "2027-01-04", end: "2027-01-31", weekdays: "1111100",
      });
      for (const [name, part, st] of [["Ana", "e", 1], ["Bo", "e", 2], ["Cy", "a", 1]]) {
        const { id: pid } = await call(base, "POST", `/api/polls/${id}/people`, { name });
        await call(base, "POST", `/api/polls/${id}/people/${pid}/paint`, { status: st, fill: { parts: part } });
      }
      await open(p, base, `/p/${id}`);
      await click(p, '[data-tab="all"]');
      await must(p, "/Evening/.test(document.querySelector('.win.first .when').textContent)", "the best moment is not an evening");
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  {
    id: "D5-day-moments", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      // Everyone, a 3-moment poll: touching a day anywhere shows all its moments side by side (owner, 2026-12-22)
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Dîner d'équipe", description: "", kind: "moment", precision: "quarter", parts: "aen", start: "2027-01-04", end: "2027-01-31", weekdays: "1111100",
      });
      const people = {};
      for (const name of ["Ana", "Bastien", "Chloé", "Farid", "Marie-Claire", "Marie-Anne", "Jean-Baptiste"]) people[name] = (await call(base, "POST", `/api/polls/${id}/people`, { name })).id;
      const paint = (name, status, slots) => call(base, "POST", `/api/polls/${id}/people/${people[name]}/paint`, { status, slots });
      await paint("Ana", 1, ["2027-01-13:a", "2027-01-13:e"]);
      await paint("Ana", 2, ["2027-01-13:n"]);
      await paint("Bastien", 1, ["2027-01-13:e", "2027-01-14:e"]);
      await paint("Bastien", 3, ["2027-01-13:a"]);
      await paint("Chloé", 1, ["2027-01-13:e", "2027-01-20:a"]); // Farid has not answered
      await open(p, base, `/p/${id}`, { lang: "fr", me: { id, pid: people.Ana } });
      await must(p, "document.querySelector('button[data-tab=\"me\"]')?.textContent === 'Moi' && document.querySelector('button[data-tab=\"all\"]')?.textContent.startsWith('Tout le monde')", "the first tab is not called Moi (owner, 2026-12-22)");
      await must(p, "!/(peign|peint|vote|répond)/i.test(document.body.innerText) && document.querySelector('.band-recap .waiting')?.textContent.startsWith('Pas encore rempli')", "a word of the old vocabulary (peindre, voter, répondre) is still shown in French");
      await click(p, '[data-tab="all"]');
      const grid = "document.querySelector('.sheet .day-grid')";
      const read = `(() => { const g = ${grid}; if (!g) return null; return { title: document.querySelector('.sheet h3').textContent, head: [...g.querySelectorAll('thead th:not(.corner)')].map((th) => th.querySelector('.moment-name').textContent + '/' + th.querySelector('.free').textContent), rows: [...g.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent).join('|')) }; })()`;
      const want = {
        title: "mer. 13 janv.",
        head: ["Après-midi/1 dispo", "Soirée/3 dispo", "Nuit/0 dispo"],
        rows: ["Ana|Dispo|Dispo|Peut-être", "Bastien|Si besoin|Dispo|Non", "Chloé|Non|Dispo|Non", "Farid|Pas encore rempli", "Marie-Claire|Pas encore rempli", "Marie-Anne|Pas encore rempli", "Jean-Baptiste|Pas encore rempli"],
      };
      // the day shown is taken out of the poll by a live edit: the sheet goes and the page behind it follows
      await click(p, '.mode-all .day[data-date="2027-01-29"] .num');
      await must(p, `!!${grid}`, "29 Jan did not open");
      await call(base, "PATCH", `/api/polls/${id}`, { end: "2027-01-28" });
      await must(p, `!document.querySelector('.sheet') && !document.querySelector('.mode-all .day.on[data-date="2027-01-29"]') && !!document.querySelector('.mode-all .day.on[data-date="2027-01-28"]')`, "the live edit that took the open day out of the poll did not close its sheet, or the page behind it was not drawn", 6000);
      await must(p, "!/Connexion perdue/.test(document.querySelector('#toast')?.textContent || '')", "the live edit with the day sheet open says the connection is lost");
      // touched on its bottom band (the night), then on its number: the same whole day both times
      for (const target of ['.mode-all .day[data-date="2027-01-13"] .band-part[data-part="n"]', '.mode-all .day[data-date="2027-01-13"] .num']) {
        await click(p, target);
        await must(p, `!!${grid}`, `touching ${target} did not open the day with all its moments`);
        const got = await p.evaluate(read);
        assert(got.title === want.title && JSON.stringify(got.head) === JSON.stringify(want.head) && JSON.stringify(got.rows) === JSON.stringify(want.rows), `the day detail after touching ${target}: ${JSON.stringify(got)}`);
        await must(p, "document.querySelectorAll('.sheet .who-line').length === 0 && !!document.querySelector('.sheet .day-grid tr.me') && document.querySelector('.sheet .day-grid tr.me th').textContent === 'Ana'", "the day detail also lists by status, or does not mark me");
        await must(p, "(() => { const s = document.querySelector('.sheet'); return s.scrollWidth <= s.clientWidth; })()", "the day detail is wider than the sheet");
        await must(p, "[...document.querySelectorAll('.sheet .day-grid tbody td[title]')].map((c) => c.title + '=' + c.getAttribute('aria-label')).slice(0, 3).join('|') === 'Disponible=Disponible|Disponible=Disponible|Peut-être=Peut-être'", "a cell does not give the full status word");
        if (target.endsWith(".num")) break;
        await click(p, ".sheet .x");
        await must(p, "!document.querySelector('.sheet')", "the day detail did not close");
      }
      // the poll gets a morning while the sheet is open: 4 columns, and at 390 px no word is cut or broken
      await call(base, "PATCH", `/api/polls/${id}`, { parts: "maen" });
      await must(p, "[...document.querySelectorAll('.sheet .day-grid .moment-name')].map((m) => m.textContent).join('|') === 'Matin|Après-midi|Soirée|Nuit'", "the open day did not follow the poll to 4 moments", 6000);
      await must(p, "[...document.querySelectorAll('.sheet .day-grid .moment-name, .sheet .day-grid tbody td, .sheet .day-grid tbody th')].every((c) => c.scrollWidth <= c.clientWidth)", "a moment name, a status or a person's name overflows its cell");
      // every name is read whole, on 2 lines if it must: Marie-Claire and Marie-Anne never look the same
      await must(p, "[...document.querySelectorAll('.sheet .day-grid tbody th')].every((th) => { const r = document.createRange(); r.selectNodeContents(th); return r.getBoundingClientRect().width <= th.clientWidth + 0.5 && th.title === th.textContent; })", "a person's name is cut in the 4-moment day detail");
      await must(p, "(() => { const s = document.querySelector('.sheet'); return s.scrollWidth <= s.clientWidth; })()", "the 4-moment day detail is wider than the sheet");
    },
  },

  {
    id: "D6-day-many", path: "/", dark: true, mask: [".expiry"],
    steps: async (p, base) => {
      // in English, 4 moments, 60 people (30 answered, 30 not), the day sheet scrolled to its end: the title and
      // the moment header stay on top of the rows, and no name or word is cut or left with a lone letter
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Offsite", description: "", kind: "moment", precision: "quarter", parts: "maen", start: "2027-01-04", end: "2027-01-31", weekdays: "1111100",
      });
      const long = ["Christopher", "Alexandrine", "Bartholomew", "Maximiliano", "Gwendolyne", "Christophorus", "Konstantinos", "Marie-Claire", "Marie-Anne", "Jean-Baptiste"];
      for (let i = 0; i < 60; i++) {
        const { id: pid } = await call(base, "POST", `/api/polls/${id}/people`, { name: i < long.length ? long[i] : `Person ${i + 1}` });
        if (i < 30) await call(base, "POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1 + (i % 3), slots: [`2027-01-13:${"maen"[i % 4]}`, "2027-01-13:e"] });
      }
      await open(p, base, `/p/${id}`, { lang: "en" });
      await click(p, '[data-tab="all"]');
      await click(p, '.mode-all .day[data-date="2027-01-13"] .num');
      await must(p, "!!document.querySelector('.sheet .day-grid') && document.querySelectorAll('.sheet .day-grid tbody tr').length === 60", "the 13 Jan sheet with 60 people did not open");
      await p.evaluate("(() => { const s = document.querySelector('.sheet'); s.scrollTop = s.scrollHeight; return true; })()");
      await sleep(200);
      // the moment header sits right under the title; the title and each header cell are on top of the rows
      await must(p, "(() => { const hb = document.querySelector('.sheet header').getBoundingClientRect().bottom; return [...document.querySelectorAll('.sheet .day-grid thead th:not(.corner)')].every((th) => Math.abs(th.getBoundingClientRect().top - hb) <= 1); })()", "the moment header is not right under the sheet title once scrolled");
      await must(p, "(() => { const at = (x, y) => document.elementFromPoint(x, y); const h = document.querySelector('.sheet header'); const r = h.getBoundingClientRect(); const pts = [[r.left + 4, r.top + 6], [r.left + r.width / 3, r.bottom - 3], [r.left + r.width / 2, r.top + r.height / 2]]; return pts.every(([x, y]) => h.contains(at(x, y))) && [...document.querySelectorAll('.sheet .day-grid thead th:not(.corner)')].every((th) => { const b = th.getBoundingClientRect(); return th.contains(at(b.left + 2, b.top + 3)) && th.contains(at(b.left + b.width / 2, b.bottom - 6)); }); })()", "a row shows through the sheet title or the moment header once scrolled");
      await must(p, "(() => { const th = document.querySelector('.sheet .day-grid thead th:not(.corner)'); const gap = parseFloat(getComputedStyle(th.closest('table')).borderSpacing); return / 0px 0px 0px (\\d+)px$/.test(getComputedStyle(th).boxShadow) && Number(getComputedStyle(th).boxShadow.match(/(\\d+)px$/)[1]) >= gap; })()", "the moment header leaves the table spacing open, so rows show through it");
      // the rows that pass under the header are of people who did not answer (the ones that drew over the title)
      await must(p, "[...document.querySelectorAll('.sheet .day-grid tbody tr')].slice(-30).every((r) => r.classList.contains('waiting'))", "the last 30 rows are not the people who did not answer");
      await must(p, "[...document.querySelectorAll('.sheet .day-grid .moment-name')].map((m) => m.textContent).join('|') === 'Morning|Afternoon|Evening|Night'", "the 4 moments are not named in English");
      await must(p, "[...document.querySelectorAll('.sheet .day-grid .moment-name, .sheet .day-grid tbody td, .sheet .day-grid tbody th')].every((c) => c.scrollWidth <= c.clientWidth)", "a moment name, a status or a name overflows its cell in English");
      // a name of up to 11 letters is on one line; a hyphenated one breaks at its hyphen, never with a lone letter
      const broken = "[...document.querySelectorAll('.sheet .day-grid tbody th, .sheet .day-grid .moment-name')].filter((th) => { const r = document.createRange(); r.selectNodeContents(th); const lines = Math.round(r.getBoundingClientRect().height / parseFloat(getComputedStyle(th).lineHeight)); return (th.matches('tbody th') && th.title !== th.textContent) || (lines > 1 && !/[-\\s]/.test(th.textContent)); }).map((th) => `${th.textContent} ${getComputedStyle(th).fontSize} ${th.clientWidth}px`).join(', ')";
      if (!(await p.waitFor(`${broken} === ''`, 5000))) throw new Error(`a one-word name or moment name is broken inside the word (fitNames, #95): ${await p.evaluate(broken)}`);
      // a compound name keeps the column's own size when each of its parts fits
      await must(p, "(() => { const th = [...document.querySelectorAll('.sheet .day-grid tbody th')].find((x) => x.textContent === 'Marie-Anne'); return th && th.style.fontSize === ''; })()", "a name whose words all fit was made smaller");
      // the shrink never goes under its 10 px floor, and a name is set smaller only when that keeps it whole: a
      // word too long even at 10 px, or a script written without spaces (it may break between any 2
      // characters), keeps the column's size and wraps (pazka/hosh-management#112). Tried on a row, then put back.
      const sizes = "[...document.querySelectorAll('.sheet .day-grid tbody th, .sheet .day-grid .moment-name')].filter((x) => x.style.fontSize).map((x) => `${x.textContent} ${x.style.fontSize}`).join(', ')";
      const small = await p.evaluate(sizes);
      assert(small.split(', ').filter(Boolean).every((x) => parseFloat(x.split(' ').pop()) >= 10), `a name or moment name is set under 10 px: ${small}`);
      const tryName = (name) => `(() => { const th = [...document.querySelectorAll('.sheet .day-grid tbody th')].find((x) => x.title === 'Person 11'); th.textContent = ${JSON.stringify(name)}; dispatchEvent(new Event('resize')); const r = document.createRange(); r.selectNodeContents(th); const lines = Math.round(r.getBoundingClientRect().height / parseFloat(getComputedStyle(th).lineHeight)); const got = JSON.stringify({ size: th.style.fontSize, lines }); th.textContent = 'Person 11'; dispatchEvent(new Event('resize')); return got; })()`;
      const cjk = JSON.parse(await p.evaluate(tryName("東京都千代田区丸の内一丁目")));
      assert(cjk.size === "", `a name written without spaces was set smaller (${cjk.size}): it may break between any 2 characters`);
      const longWord = JSON.parse(await p.evaluate(tryName("Ægidiusbartholomew")));
      assert(longWord.size === "" || (parseFloat(longWord.size) >= 10 && longWord.lines === 1), `"Ægidiusbartholomew" was set to ${longWord.size} and still takes ${longWord.lines} lines: smaller only when it then stays whole`);
    },
  },

  {
    id: "D3-moment-sheet", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      // in French, as the owner's mock-up: an afternoon + evening poll with a description
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Apéro de Noël", description: "On se retrouve chez Léa, chacun apporte un truc à boire.\nDites-moi vos créneaux avant le 31 !",
        kind: "moment", precision: "quarter", parts: "ae", start: "2027-01-04", end: "2027-01-31", weekdays: "1111111",
      });
      const { id: a } = await call(base, "POST", `/api/polls/${id}/people`, { name: "Ana" });
      await call(base, "POST", `/api/polls/${id}/people/${a}/paint`, { status: 1, slots: ["2027-01-08:e", "2027-01-09:e", "2027-01-15:e", "2027-01-16:a"] });
      await call(base, "POST", `/api/polls/${id}/people/${a}/paint`, { status: 2, slots: ["2027-01-09:a"] });
      await open(p, base, `/p/${id}`, { lang: "fr", me: { id, pid: a } });
      // the line under the title, then the organizer's description
      await must(p, "document.querySelector('.poll-head .asks')?.textContent === \"Moments proposés : l'après-midi et la soirée\"", "the header does not say which moments are asked");
      await must(p, "(() => { const a = document.querySelector('.poll-head .asks'); const d = document.querySelector('.poll-head .desc'); return !!a && !!d && !!(a.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING); })()", "the description is not after the \"voting for\" line");
      await must(p, "document.querySelector('.bands-legend')?.textContent === 'Chaque jour, de haut en bas : après-midi, soirée'", "the band legend is missing or wrong");
      await p.evaluate("scrollTo(0, 0)");
      await click(p, "#moment");
      await must(p, "document.querySelector('.sheet h3')?.textContent === 'Quel moment remplir ?' && [...document.querySelectorAll('.sheet .opt strong')].map((o) => o.textContent).join('|') === 'Toute la journée|Après-midi|Soirée'", "the moment sheet is not in French or does not list the poll's moments");
      await must(p, "[...document.querySelectorAll('.sheet .opt small')].map((o) => o.textContent).join('|') === 'les 2 moments à la fois|bande du haut|bande du bas'", "the moment sheet does not say where each moment is drawn");
    },
  },

  {
    id: "D4-moments-edited", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      const { id } = await call(base, "POST", "/api/polls", {
        title: "Team dinner", description: "", kind: "moment", precision: "quarter", parts: "aen", start: "2027-01-04", end: "2027-01-31", weekdays: "1111111",
      });
      const { id: bo } = await call(base, "POST", `/api/polls/${id}/people`, { name: "Bo" });
      // an old "No" (saved before 2026-12-21) on a moment: drawn blank in Fill and in the Table, never red
      await call(base, "POST", `/api/polls/${id}/people/${bo}/paint`, { status: 1, slots: ["2027-01-20:a"] });
      await call(base, "POST", `/api/polls/${id}/people/${bo}/paint`, { status: 4, slots: ["2027-01-20:n"] });
      await open(p, base, `/p/${id}`, { me: { id, pid: bo } });
      await must(p, "[...document.querySelectorAll('.day[data-date=\"2027-01-20\"] .band-part')].map((b) => b.classList[1]).join() === 's1,s0,s0' && !document.querySelector('.band-part.s4')", "an old No on a moment is not drawn blank in Fill");
      await click(p, '[data-tab="table"]');
      await must(p, "document.querySelectorAll('.grid-table td.s1').length === 1 && !document.querySelector('.grid-table td.s4')", "an old No on a moment is not drawn blank in the Table");
      await click(p, '[data-tab="me"]');
      // a moment picked here does not change the legend of Everyone, which still names every band
      await click(p, "#moment");
      await click(p, "#moment-e");
      await must(p, "/Moment: Evening/.test(document.querySelector('#moment').textContent)", "Evening was not picked");
      await click(p, '[data-tab="all"]');
      await must(p, "document.querySelector('.bands-legend')?.textContent === 'Each day, top to bottom: afternoon, evening, night'", "the Everyone legend follows the moment picked for filling");
      await click(p, '[data-tab="me"]');
      await must(p, "document.querySelector('.bands-legend')?.textContent === 'You are filling only: Evening (band 2)'", "back on Fill, the legend does not say the moment picked");
      // a save from elsewhere (live update) keeps the moment picked
      await call(base, "POST", `/api/polls/${id}/people/${bo}/paint`, { status: 1, slots: ["2027-01-05:a"] });
      await must(p, "document.querySelector('.day[data-date=\"2027-01-05\"] .band-part')?.classList.contains('s1')", "the live update did not arrive");
      await must(p, "/Moment: Evening/.test(document.querySelector('#moment')?.textContent || '')", "a live update dropped the moment picked");
      // so does an edit of the poll that keeps that moment; a tap still paints only the evening
      await call(base, "PATCH", `/api/polls/${id}`, { parts: "ae" });
      await must(p, "document.querySelectorAll('.day[data-date=\"2027-01-14\"] .band-part').length === 2", "the edit did not arrive");
      await must(p, "/Moment: Evening/.test(document.querySelector('#moment')?.textContent || '')", "an edit that keeps the evening dropped the moment picked");
      await click(p, '.brush[data-status="1"]');
      await press(p, day("2027-01-14"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-14:e": 1, "2027-01-14:a": 0 }, "after an edit that keeps the evening, a tap did not paint only the evening");
      await call(base, "PATCH", `/api/polls/${id}`, { parts: "aen" });
      await must(p, "document.querySelectorAll('.day[data-date=\"2027-01-14\"] .band-part').length === 3", "the night did not come back");
      // Night picked, then someone removes the night from the poll (another device): the page goes back
      // to the whole day, nothing is dimmed, and a tap paints every moment left
      await click(p, "#moment");
      await click(p, "#moment-n");
      await call(base, "PATCH", `/api/polls/${id}`, { parts: "ae" });
      await must(p, "document.querySelectorAll('.day[data-date=\"2027-01-12\"] .band-part').length === 2", "the page did not load the poll's new moments");
      await must(p, "/Moment: Whole day/.test(document.querySelector('#moment').textContent) && !document.querySelector('.band-part.dim')", "a moment the poll no longer has is still picked");
      await click(p, '.brush[data-status="1"]');
      await press(p, day("2027-01-12"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-12:a": 1, "2027-01-12:e": 1 }, "after the edit, a tap did not paint every moment left");
      // a poll with a single moment, the one picked: no Moment button, no band legend, nothing picked any more
      // (a tap paints the only moment), the header names it
      await click(p, "#moment");
      await click(p, "#moment-e");
      await call(base, "PATCH", `/api/polls/${id}`, { parts: "e" });
      await must(p, "document.querySelector('.poll-head .asks')?.textContent === \"Moment offered: the evening\"", "a 1-moment poll does not say which moment is asked");
      await must(p, "!document.querySelector('#moment') && !document.querySelector('.bands-legend') && !document.querySelector('.band-part.dim')", "a 1-moment poll shows moment controls, or keeps a moment picked");
      await press(p, day("2027-01-13"), 60);
      await sendDraft(p);
      await serverHas(base, id, "Bo", { "2027-01-13:e": 1 }, "on a 1-moment poll, a tap did not paint the moment");
      // back to 2 moments: the moment picked before the 1-moment edit does not come back
      await call(base, "PATCH", `/api/polls/${id}`, { parts: "ae" });
      await must(p, "document.querySelectorAll('.day[data-date=\"2027-01-13\"] .band-part').length === 2", "the page did not load the 2 moments again");
      await must(p, "/Moment: Whole day/.test(document.querySelector('#moment')?.textContent || '') && !document.querySelector('.band-part.dim')", "the moment picked before the 1-moment edit came back");
      await p.evaluate("scrollTo(0, 0)");
    },
  },

  // ---------- editing, travel, missing poll ----------
  {
    id: "E1-edit", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id } = await seedTrip(base);
      await open(p, base, `/p/${id}`);
      // Cancel leaves the poll as it was, on the page and on the server
      const version = (await call(base, "GET", `/api/polls/${id}`)).version;
      await click(p, "#edit");
      await p.evaluate(`(() => { const t = document.querySelector('input[name=title]'); t.value = 'Not this one'; t.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, await byText(p, ".actions .btn.ghost", "Cancel", "t-cancel"));
      await must(p, "!document.querySelector('input[name=title]') && document.querySelector('.poll-title')?.textContent === 'Ski trip with the team'", "Cancel did not close the form, or kept the typed title");
      assert((await call(base, "GET", `/api/polls/${id}`)).version === version, "Cancel saved something");
      await click(p, "#edit");
      await must(p, "document.querySelector('input[name=title]')?.value === 'Ski trip with the team'", "the form kept the cancelled title");
      await p.evaluate(`(() => { const t = document.querySelector('input[name=title]'); t.value = 'Ski trip 2027'; t.dispatchEvent(new Event('input')); return true; })()`);
      await click(p, "#save");
      await must(p, "document.querySelector('.poll-title')?.textContent === 'Ski trip 2027'", "the new title is not shown");
      const v = await call(base, "GET", `/api/polls/${id}`);
      assert(v.settings.title === "Ski trip 2027", "the title was not saved");
      await click(p, "#edit");
      await must(p, "document.querySelector('input[name=title]')?.value === 'Ski trip 2027'", "the edit form does not show the poll");
    },
  },
  {
    id: "E2-my-travel", path: "/", mask: [".expiry"],
    steps: async (p, base) => {
      const { id, pids } = await seedTrip(base);
      await open(p, base, `/p/${id}`, { me: { id, pid: pids.Ana } });
      // a travel time that fails after the language button rebuilt the page: the rebuilt page, on the same
      // poll, says so (before, nothing told the visitor), and shows the value the server kept
      const kept = await p.evaluate("document.querySelector('select[name=travel]').value");
      const off = p.on("Fetch.requestPaused", (e) => setTimeout(() => p.send("Fetch.fulfillRequest", {
        requestId: e.requestId, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from('{"error":"unavailable"}').toString("base64"),
      }).catch(() => {}), 1500));
      await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/people/*", requestStage: "Request" }] });
      await p.evaluate(`(() => { const s = document.querySelector('select[name=travel]'); s.value = 'half'; s.dispatchEvent(new Event('change')); return true; })()`);
      await click(p, "button.lang");
      await must(p, "document.documentElement.lang === 'fr' && !!document.querySelector('select[name=travel]')", "the language button did not rebuild the poll in French");
      await must(p, "/^Échec de l'enregistrement/.test(document.querySelector('#toast')?.textContent || '') && !document.querySelector('#toast').hidden", "a travel time that failed after the page was rebuilt says nothing", 5000);
      await must(p, `document.querySelector('select[name=travel]').value === ${JSON.stringify(kept)}`, "after the failure, the travel time shown is not the one the server kept");
      await p.send("Fetch.disable");
      off();
      await click(p, "button.lang");
      await must(p, "document.documentElement.lang === 'en' && document.querySelector('#toast').hidden", "back in English, or the toast still shows", 6000);
      await p.evaluate(`(() => { const s = document.querySelector('select[name=travel]'); s.value = 'full'; s.dispatchEvent(new Event('change')); return true; })()`);
      const end = Date.now() + 5000;
      let travel;
      while (Date.now() < end && travel !== "full") {
        travel = (await call(base, "GET", `/api/polls/${id}`)).people.find((x) => x.name === "Ana").travel;
        await sleep(100);
      }
      assert(travel === "full", `Ana's travel is ${travel}`);
      await p.evaluate("scrollTo(0, 0)");
    },
  },
  {
    id: "E4-expiry-share", path: "/", mask: [".expiry", "#toast"],
    steps: async (p, base) => {
      // a poll far in the future, so the page does not depend on the real date; "today" is pinned
      // 50 days after its last change (it is deleted after 60: the 14-day warning shows)
      const { id } = await call(base, "POST", "/api/polls", { title: "Summer party", description: "", kind: "day", start: "2028-06-05", end: "2028-06-11", weekdays: "1111111" });
      const v = await call(base, "GET", `/api/polls/${id}`);
      const today = new Date(v.updatedAt + 50 * 86400000).toISOString().slice(0, 10);
      await open(p, base, `/p/${id}`, { today });
      await must(p, "document.querySelector('.expiry.soon')?.textContent.startsWith('This poll will be deleted on')", "the 14-day warning is not shown");
      // Copy the link: the poll's address is in the clipboard
      await p.grant(["clipboardReadWrite", "clipboardSanitizedWrite"], base);
      const asked = p.dialogs(() => ({ accept: true }));
      try {
        await click(p, "#share");
        await must(p, "document.querySelector('#toast')?.textContent === 'Link copied'", "the link was not copied");
        const copied = await p.evaluate("navigator.clipboard.readText()");
        assert(copied === `${base}/p/${id}`, `the clipboard holds ${copied}`);
        assert(asked.seen.length === 0, "the copy fell back to a prompt");
      } finally {
        asked.off();
      }
    },
  },
  {
    id: "E3-not-found", path: "/",
    steps: async (p, base) => {
      await open(p, base, "/p/AAAAAAAAAAAAAAAAAAAAAA");
      await must(p, "/does not exist/.test(document.querySelector('h1').textContent)", "a missing poll is not reported");
    },
  },
];
