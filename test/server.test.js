// The API through real HTTP: what is saved is read back from the server, never from what was sent.
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";

import { CSP, requestId } from "../server/app.js";
import { EXPIRY_MS, Store } from "../server/store.js";
import { RateLimiter, addressKey, clientAddress, hashAddress, trustedProxies } from "../server/guard.js";
import { poll, start } from "./helpers.js";

let s;
before(async () => {
  s = await start();
});
after(() => s.close());

let n = 0;
const ip = () => `203.0.113.${++n}`;

async function newPoll(over = {}, as = ip()) {
  const r = await s.call("POST", "/api/polls", poll(over), { as });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}

test("create, then read back the poll as stored", async () => {
  const as = ip();
  const id = await newPoll({ title: "  Ski   trip " }, as);
  assert.match(id, /^[A-Za-z0-9_-]{22}$/);
  const r = await s.call("GET", `/api/polls/${id}`, undefined, { as });
  assert.equal(r.status, 200);
  assert.equal(r.json.settings.title, "Ski trip");
  assert.equal(r.json.settings.description, "Where: the Alps\nBring boots");
  assert.equal(r.json.settings.length, 3);
  assert.deepEqual(r.json.people, []);
  assert.equal(r.json.expiresAt - r.json.updatedAt, EXPIRY_MS);
  assert.equal((await s.call("GET", "/api/polls/AAAAAAAAAAAAAAAAAAAAAA")).status, 404);
});

test("10 polls per address over 2 months (owner, 2026-12-29), then refused; another address is not affected", async () => {
  const as = ip();
  for (let i = 0; i < 10; i++) await newPoll({}, as);
  const q = await s.call("GET", "/api/quota", undefined, { as });
  assert.deepEqual([q.json.used, q.json.left, q.json.max], [10, 0, 10]);
  assert.ok(q.json.nextAt > Date.now());
  const r = await s.call("POST", "/api/polls", poll(), { as });
  assert.equal(r.status, 429);
  assert.equal(r.json.error, "quota_reached");
  assert.equal((await s.call("POST", "/api/polls", poll(), { as: ip() })).status, 201);
});

test("the quota counts creations, not live polls: a deleted poll does not give the slot back", () => {
  let now = Date.UTC(2027, 0, 1);
  const st = new Store(":memory:", { pollsPerIp: 2, livePolls: 100, maxBytes: 1e9 });
  st.createPoll(poll(), "a", now);
  st.createPoll(poll(), "a", now + 1000);
  st.db.exec("DELETE FROM polls");
  assert.equal(st.quota("a", now + 2000).left, 0);
  // 60 days later the oldest creation stops counting
  now += EXPIRY_MS + 500;
  assert.equal(st.quota("a", now).left, 1);
  st.close();
});

test("an IPv6 address counts per /64; X-Forwarded-For only from a trusted proxy", () => {
  assert.equal(addressKey("2001:db8:1:2:aaaa::1"), addressKey("2001:db8:1:2:ffff:1:2:3"));
  assert.notEqual(addressKey("2001:db8:1:2::1"), addressKey("2001:db8:1:3::1"));
  assert.equal(addressKey("2001:0db8:0001:0002::1"), "2001:db8:1:2::/64");
  assert.equal(hashAddress("k", "2001:db8:1:2::1"), hashAddress("k", "2001:db8:1:2::9"));
  const bl = trustedProxies("127.0.0.0/8,::1/128,172.16.0.0/12");
  const req = (peer, xff) => ({ socket: { remoteAddress: peer }, headers: xff ? { "x-forwarded-for": xff } : {} });
  assert.equal(clientAddress(req("172.18.0.1", "198.51.100.7"), bl), "198.51.100.7");
  assert.equal(clientAddress(req("172.18.0.1", "1.1.1.1, 198.51.100.7, 127.0.0.1"), bl), "198.51.100.7");
  assert.equal(clientAddress(req("198.51.100.9", "1.2.3.4"), bl), "198.51.100.9"); // not a proxy: header ignored
  assert.equal(clientAddress(req("::ffff:172.18.0.1", "198.51.100.7"), bl), "198.51.100.7");
});

test("bodies: JSON only, 16 KB at most, validated field by field", async () => {
  const as = ip();
  let r = await s.call("POST", "/api/polls", undefined, { as, raw: "title=x", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(r.status, 415);
  r = await s.call("POST", "/api/polls", undefined, { as, raw: "{bad", headers: { "Content-Type": "application/json" } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "bad_json");
  r = await s.call("POST", "/api/polls", poll({ description: "x".repeat(17000) }), { as });
  assert.equal(r.status, 413);
  r = await s.call("POST", "/api/polls", poll({ title: "" }), { as });
  assert.deepEqual(r.json, { error: "title_required", field: "title" });
  r = await s.call("POST", "/api/polls", poll({ end: "2026-01-01" }), { as });
  assert.deepEqual(r.json, { error: "end_before_start", field: "end" });
  // nothing above was created: the quota is untouched
  assert.equal((await s.call("GET", "/api/quota", undefined, { as })).json.used, 0);
});

test("bodies: a streamed body (no Content-Length) is cut at 16 KB, nothing is read past it or stored", async () => {
  const as = ip();
  const body = JSON.stringify({ ...poll(), pad: "x".repeat(40000) }); // valid poll + an ignored field
  const answer = await new Promise((resolve) => {
    const u = new URL(s.base + "/api/polls");
    const req = request(
      { host: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "Content-Type": "application/json", "Transfer-Encoding": "chunked", "X-Forwarded-For": as } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
        res.on("error", () => resolve(res.statusCode));
      },
    );
    req.on("error", (e) => resolve(e.code)); // the server may reset the connection after its 413
    for (let i = 0; i < body.length; i += 4000) req.write(body.slice(i, i + 4000));
    req.end();
  });
  assert.ok([413, "ECONNRESET", "EPIPE"].includes(answer), `got ${answer}`);
  assert.equal((await s.call("GET", "/api/quota", undefined, { as })).json.used, 0);
});

test("settings check: every field refuses a bad value with its own code (400, never 500)", async () => {
  const as = ip();
  const cases = [
    [{ start: "zzz" }, "start", "bad_date"],
    [{ end: "zzz" }, "end", "bad_date"],
    [{ end: "2027-13-45" }, "end", "bad_date"],
    [{ precision: "hour" }, "precision", "bad_precision"],
    [{ precision: "half", parts: "x" }, "parts", "bad_parts"],
    [{ kind: "week" }, "kind", "bad_kind"],
    [{ length: 99 }, "length", "bad_length"],
    [{ weekdays: "12" }, "weekdays", "bad_weekdays"],
    [{ travel: "x".repeat(5000) }, "travel", "bad_travel"],
  ];
  for (const [over, field, error] of cases) {
    const r = await s.call("POST", "/api/polls", poll(over), { as });
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.deepEqual(r.json, { error, field }, JSON.stringify(over));
  }
  const id = await newPoll();
  for (const [over, field, error] of cases) {
    const r = await s.call("PATCH", `/api/polls/${id}`, over, { as });
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.deepEqual(r.json, { error, field }, JSON.stringify(over));
  }
  assert.equal((await s.call("GET", "/api/quota", undefined, { as })).json.used, 0);
  assert.equal(s.store.changes(id).filter((c) => c.kind === "settings").length, 0, "no refused edit is recorded");
});

test("people: name and travel time are checked on add and on edit; nothing bad is stored", async () => {
  const id = await newPoll();
  const as = ip();
  const add = (body) => s.call("POST", `/api/polls/${id}/people`, body, { as });
  const people = async () => (await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.people;
  assert.deepEqual((await add({ name: "Ana", travel: "x".repeat(5000) })).json, { error: "bad_travel", field: "travel" });
  assert.deepEqual((await add({ name: "Ana", travel: 3 })).json, { error: "bad_travel", field: "travel" });
  assert.deepEqual((await add({ name: "  " })).json, { error: "name_required", field: "name" });
  assert.deepEqual((await add({ name: "a".repeat(41) })).json, { error: "name_too_long", field: "name" });
  assert.deepEqual(await people(), []);
  const r = await add({ name: "Ana", travel: "full" });
  assert.equal(r.status, 201);
  const edit = (body) => s.call("PATCH", `/api/polls/${id}/people/${r.json.id}`, body, { as });
  for (const [body, error, field] of [
    [{ travel: "x".repeat(5000) }, "bad_travel", "travel"],
    [{ travel: "fast" }, "bad_travel", "travel"],
    [{ name: "" }, "name_required", "name"],
    [{ name: "a".repeat(41) }, "name_too_long", "name"],
  ]) {
    const e = await edit(body);
    assert.equal(e.status, 400, JSON.stringify(body));
    assert.deepEqual(e.json, { error, field });
  }
  assert.deepEqual((await people()).map((p) => [p.name, p.travel]), [["Ana", "full"]]);
  // the page's Rename sends the name alone: the travel time is kept
  assert.equal((await edit({ name: "Maxime" })).status, 200);
  assert.deepEqual((await people()).map((p) => [p.name, p.travel]), [["Maxime", "full"]]);
  assert.equal((await edit({ name: "Ana B", travel: null })).status, 200);
  assert.deepEqual((await people()).map((p) => [p.name, p.travel]), [["Ana B", null]]);
  // a name of exactly 40 characters is accepted; a missing one is required, not too long
  assert.equal((await edit({ name: "n".repeat(40) })).status, 200);
  assert.deepEqual((await edit({ name: null })).json, { error: "name_required", field: "name" });
  assert.deepEqual((await add({})).json, { error: "name_required", field: "name" });
  // an edit that changes nothing moves no version and records nothing (no page reloads)
  const version = (await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.version;
  const records = s.store.changes(id).length;
  for (const body of [{}, { name: "n".repeat(40) }, { travel: null }]) {
    const e = await edit(body);
    assert.equal(e.status, 200);
    assert.equal(e.json.version, version, JSON.stringify(body));
  }
  assert.equal((await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.version, version);
  assert.equal(s.store.changes(id).length, records);
});

test("writes on a poll that does not exist answer 404 poll_not_found", async () => {
  const as = ip();
  const gone = "AAAAAAAAAAAAAAAAAAAAAA";
  const id = await newPoll();
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Ana" }, { as })).json.id;
  for (const [method, path, body] of [
    ["GET", `/api/polls/${gone}`],
    ["PATCH", `/api/polls/${gone}`, { title: "x" }],
    ["POST", `/api/polls/${gone}/people`, { name: "Ana" }],
    ["PATCH", `/api/polls/${gone}/people/${pid}`, { name: "Bo" }],
    ["DELETE", `/api/polls/${gone}/people/${pid}`],
    ["POST", `/api/polls/${gone}/people/${pid}/paint`, { status: 1, slots: ["2027-01-04"] }],
  ]) {
    const r = await s.call(method, path, body, { as });
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.equal(r.json.error, "poll_not_found", `${method} ${path}`);
  }
});

test("people: a name is unique whatever its case; picking it again means 'this is me'", async () => {
  const id = await newPoll();
  const a = await s.call("POST", `/api/polls/${id}/people`, { name: "Zoé" });
  assert.equal(a.status, 201);
  const again = await s.call("POST", `/api/polls/${id}/people`, { name: "  ZOÉ " });
  assert.equal(again.status, 200);
  assert.equal(again.json.id, a.json.id);
  const b = await s.call("POST", `/api/polls/${id}/people`, { name: "Max", travel: "full" });
  const ren = await s.call("PATCH", `/api/polls/${id}/people/${b.json.id}`, { name: "zoé" });
  assert.equal(ren.status, 409);
  assert.equal(ren.json.error, "name_taken");
  await s.call("PATCH", `/api/polls/${id}/people/${b.json.id}`, { name: "Maxime", travel: null });
  const r = await s.call("GET", `/api/polls/${id}`);
  assert.deepEqual(r.json.people.map((p) => [p.name, p.travel]), [["Zoé", null], ["Maxime", null]]);
  assert.equal((await s.call("POST", `/api/polls/${id}/people`, { name: "x".repeat(41) })).json.error, "name_too_long");
  assert.equal((await s.call("PATCH", `/api/polls/${id}/people/999999`, { name: "y" })).status, 404);
});

test("at most 60 people per poll", async () => {
  const id = await newPoll();
  for (let i = 0; i < 60; i++) s.store.addPerson(id, { name: `p${i}` });
  const r = await s.call("POST", `/api/polls/${id}/people`, { name: "one more" });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "too_many_people");
});

test("painting: strokes, quick fills, only blanks, eraser; read back as one character per slot", async () => {
  const id = await newPoll({ kind: "day", start: "2027-03-01", end: "2027-03-07" });
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Ana" })).json.id;
  const paint = (body) => s.call("POST", `/api/polls/${id}/people/${pid}/paint`, body);
  const answers = async () => (await s.call("GET", `/api/polls/${id}`)).json.people[0].answers;
  let r = await paint({ status: 1, slots: ["2027-03-01", "2027-03-02", "2030-01-01"] });
  assert.equal(r.json.changed, 2);
  assert.equal(await answers(), "1100000");
  await paint({ status: 4, fill: { weekdays: "0000011" } });
  assert.equal(await answers(), "1100044");
  // "only blank days": an old No (4, saved by a page from before 2026-12-21) is blank too (D3)
  await paint({ status: 2, fill: {}, onlyBlank: true });
  assert.equal(await answers(), "1122222");
  await paint({ status: 0, slots: ["2027-03-02"] });
  assert.equal(await answers(), "1022222");
  r = await paint({ status: 2, slots: ["2027-03-06"] }); // already Maybe: nothing changes
  assert.equal(r.json.changed, 0);
  assert.equal((await paint({ status: 7, slots: [] })).json.error, "bad_status");
  assert.equal((await paint({ status: 1 })).json.error, "bad_slots");
  // a quick fill with a bad bound or a bad weekday mask paints nothing
  for (const fill of [{ from: "zzz" }, { to: "2027-02-30" }, { weekdays: "12" }, { weekdays: 1111111 }]) {
    const r = await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 3, fill }, { as: "203.0.113.250" });
    assert.deepEqual(r.json, { error: "bad_slots", field: "slots" }, JSON.stringify(fill));
  }
  assert.equal(await answers(), "1022222");
  assert.equal((await paint({ status: 1, slots: Array(601).fill("2027-03-01") })).status, 400);
  // every change is recorded with what it replaced (Q39)
  const log = s.store.changes(id);
  assert.deepEqual(log[0].data, { person: pid, status: 0, before: { "2027-03-02": 1 } });
  assert.deepEqual(log[1].data.before, { "2027-03-03": 0, "2027-03-04": 0, "2027-03-05": 0, "2027-03-06": 4, "2027-03-07": 4 });
  assert.deepEqual(log[2].data, { person: pid, status: 4, before: { "2027-03-06": 0, "2027-03-07": 0 } });
});

test("removing a person keeps their whole line in the record", async () => {
  const id = await newPoll({ kind: "day", start: "2027-03-01", end: "2027-03-03" });
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Bo" })).json.id;
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 3, slots: ["2027-03-02"] });
  assert.equal((await s.call("DELETE", `/api/polls/${id}/people/${pid}`)).status, 200);
  assert.deepEqual((await s.call("GET", `/api/polls/${id}`)).json.people, []);
  const [last] = s.store.changes(id);
  assert.equal(last.kind, "person_delete");
  assert.deepEqual(last.data, { person: pid, name: "Bo", travel: null, cells: { "2027-03-02": 3 } });
});

test("settings: anyone edits; days leaving the range are hidden, not deleted; precision converts", async () => {
  const id = await newPoll({ kind: "day", start: "2027-03-01", end: "2027-03-03" });
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Cy" })).json.id;
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1, fill: {} });
  let r = await s.call("PATCH", `/api/polls/${id}`, { end: "2027-03-02", title: "New" });
  assert.equal(r.status, 200);
  let g = (await s.call("GET", `/api/polls/${id}`)).json;
  assert.equal(g.settings.title, "New");
  assert.equal(g.people[0].answers, "11");
  await s.call("PATCH", `/api/polls/${id}`, { end: "2027-03-03" });
  assert.equal((await s.call("GET", `/api/polls/${id}`)).json.people[0].answers, "111");
  // whole day -> parts: each part gets the day's status
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  g = (await s.call("GET", `/api/polls/${id}`)).json;
  assert.equal(g.people[0].answers, "111111");
  // parts -> whole day keeps the worst part
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 4, slots: ["2027-03-02:e"] });
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 2, slots: ["2027-03-03:d"] });
  // the old whole-day answers (all Yes) must not win over what was painted since
  await s.call("PATCH", `/api/polls/${id}`, { precision: "day" });
  assert.equal((await s.call("GET", `/api/polls/${id}`)).json.people[0].answers, "142");
  // and back: the parts get the day's current status, not the parts stored before
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1, slots: ["2027-03-02"] });
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 0, slots: ["2027-03-03"] });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  assert.equal((await s.call("GET", `/api/polls/${id}`)).json.people[0].answers, "111100");
  // a day whose parts are all blank becomes blank
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 0, slots: ["2027-03-01:d", "2027-03-01:e"] });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "day" });
  assert.equal((await s.call("GET", `/api/polls/${id}`)).json.people[0].answers, "010");
  // changing which parts a parts poll has converts nothing
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "quarter", parts: "maen" });
  assert.equal((await s.call("GET", `/api/polls/${id}`)).json.people[0].answers.length, 12);
  assert.equal((await s.call("PATCH", `/api/polls/${id}`, { weekdays: "0000000" })).json.field, "weekdays");
  assert.equal(s.store.changes(id).filter((c) => c.kind === "settings").length, 8);
});

test("precision changes keep what they overwrite or remove in the change record (Q39); parts to parts converts nothing", async () => {
  const id = await newPoll({ kind: "day", precision: "day", parts: "", start: "2027-03-01", end: "2027-03-03" });
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Cy" })).json.id;
  const answers = async () => (await s.call("GET", `/api/polls/${id}`)).json.people[0].answers;
  const lastReplaced = () => s.store.changes(id).find((c) => c.kind === "settings").data.replaced;
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1, fill: {} });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  assert.equal(await answers(), "111111");
  assert.equal(lastReplaced(), undefined, "filling empty parts replaces nothing");
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 4, slots: ["2027-03-02:e"] });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "day" });
  assert.equal(await answers(), "141");
  assert.deepEqual(lastReplaced(), [{ person: pid, before: { "2027-03-02": 1 } }]);
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  assert.equal(await answers(), "114411");
  assert.deepEqual(lastReplaced(), [{ person: pid, before: { "2027-03-02:d": 1 } }]);
  // a removed cell is recorded too: the day is blanked while in parts, then whole days again
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 0, slots: ["2027-03-03:d", "2027-03-03:e"] });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "day" });
  assert.equal(await answers(), "140");
  assert.deepEqual(lastReplaced(), [{ person: pid, before: { "2027-03-03": 1 } }]);
  // parts -> other parts: each part keeps its letter, nothing is converted or replaced
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "quarter", parts: "maen" });
  assert.equal(await answers(), "001000400000");
  assert.equal(lastReplaced(), undefined);
});

test("parts unticked in Edit poll stay out of the whole day: a hidden No does not turn the day into a No", async () => {
  const id = await newPoll({ kind: "day", precision: "quarter", parts: "maen", start: "2027-03-01", end: "2027-03-01" });
  const as = ip();
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Ana" }, { as })).json.id;
  const answers = async () => (await s.call("GET", `/api/polls/${id}`)).json.people[0].answers;
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1, slots: ["2027-03-01:m", "2027-03-01:e", "2027-03-01:n"] }, { as });
  await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 4, slots: ["2027-03-01:a"] }, { as });
  assert.equal(await answers(), "1411");
  await s.call("PATCH", `/api/polls/${id}`, { parts: "men" }, { as }); // afternoon unticked: its No is hidden, still stored
  assert.equal(await answers(), "111");
  await s.call("PATCH", `/api/polls/${id}`, { precision: "day" }, { as });
  assert.equal(await answers(), "1");
});

test("a precision change records what it replaced for each person separately", async () => {
  const id = await newPoll({ kind: "day", precision: "day", parts: "", start: "2027-03-01", end: "2027-03-03" });
  const ana = (await s.call("POST", `/api/polls/${id}/people`, { name: "Ana" })).json.id;
  const bo = (await s.call("POST", `/api/polls/${id}/people`, { name: "Bo" })).json.id;
  const cy = (await s.call("POST", `/api/polls/${id}/people`, { name: "Cy" })).json.id; // nothing replaced: not listed
  await s.call("POST", `/api/polls/${id}/people/${ana}/paint`, { status: 1, fill: {} });
  await s.call("POST", `/api/polls/${id}/people/${bo}/paint`, { status: 4, fill: {} });
  await s.call("POST", `/api/polls/${id}/people/${cy}/paint`, { status: 2, fill: {} });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "half", parts: "de" });
  await s.call("POST", `/api/polls/${id}/people/${ana}/paint`, { status: 2, slots: ["2027-03-01:d"] });
  await s.call("POST", `/api/polls/${id}/people/${bo}/paint`, { status: 1, slots: ["2027-03-03:d", "2027-03-03:e"] });
  await s.call("PATCH", `/api/polls/${id}`, { precision: "day" });
  const people = (await s.call("GET", `/api/polls/${id}`)).json.people;
  assert.deepEqual(people.map((p) => p.answers), ["211", "441", "222"]);
  const replaced = s.store.changes(id).find((c) => c.kind === "settings").data.replaced;
  assert.deepEqual(replaced, [
    { person: ana, before: { "2027-03-01": 1 } },
    { person: bo, before: { "2027-03-03": 4 } },
  ]);
});

test("every saved change moves the version and the expiry date", async () => {
  let t = Date.UTC(2027, 0, 1);
  const st = new Store(":memory:", { pollsPerIp: 5, livePolls: 100, maxBytes: 1e9 });
  const id = st.createPoll(poll(), "a", t);
  const v0 = st.getPoll(id).version;
  const { id: pid } = st.addPerson(id, { name: "a" }, (t += 1000));
  st.paint(id, pid, { status: 1, fill: {} }, (t += 1000));
  const p = st.getPoll(id);
  assert.equal(p.version, v0 + 2);
  assert.equal(p.updatedAt, t);
  assert.equal(p.expiresAt, t + EXPIRY_MS);
  st.close();
});

test("cleanup: a poll without a change for 60 days is deleted, a younger one is kept", () => {
  const t = Date.UTC(2027, 0, 1);
  const st = new Store(":memory:", { pollsPerIp: 5, livePolls: 100, maxBytes: 1e9 });
  const old = st.createPoll(poll(), "a", t);
  const young = st.createPoll(poll(), "b", t + 5 * 86400000);
  const { id: pid } = st.addPerson(old, { name: "x" }, t);
  assert.deepEqual(st.purge(t + EXPIRY_MS + 1), { polls: 1, creations: 1 });
  assert.equal(st.getPoll(old), null);
  assert.ok(st.getPoll(young));
  // its people and answers went with it
  assert.equal(st.db.prepare("SELECT COUNT(*) AS n FROM people WHERE id = ?").get(pid).n, 0);
  st.close();
});

test("global caps: past the live-poll cap or the database size, creation stops and /healthz says so", async () => {
  const t = await start({ env: { APP_MAX_LIVE_POLLS: "2" } });
  try {
    await t.call("POST", "/api/polls", poll(), { as: "198.51.100.1" });
    await t.call("POST", "/api/polls", poll(), { as: "198.51.100.2" });
    const r = await t.call("POST", "/api/polls", poll(), { as: "198.51.100.3" });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, "capacity");
    const h = await t.call("GET", "/healthz");
    assert.equal(h.json.polls_full, true);
    assert.equal(h.json.polls, 2);
    assert.ok(t.lines.some((l) => l.event === "capacity_reached" && l.level === "warn"));
  } finally {
    await t.close();
  }
  const u = await start({ env: { APP_MAX_DB_MB: "1" } });
  try {
    u.store.db.exec("CREATE TABLE filler (x BLOB); INSERT INTO filler VALUES (zeroblob(1100000));");
    assert.equal((await u.call("POST", "/api/polls", poll(), { as: "198.51.100.4" })).status, 503);
    assert.equal((await u.call("GET", "/healthz")).json.db_full, true);
  } finally {
    await u.close();
  }
});

test("rate limit: reads per address per minute", async () => {
  const t = await start({ env: { APP_READS_PER_MIN: "3" } });
  try {
    const id = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.25" })).json.id;
    const as = "198.51.100.26";
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await t.call("GET", `/api/polls/${id}`, undefined, { as })).status);
    assert.deepEqual(codes, [200, 200, 200, 429]);
    assert.equal((await t.call("GET", `/api/polls/${id}`, undefined, { as: "198.51.100.27" })).status, 200);
    assert.ok(t.lines.some((l) => l.event === "rate_limited"));
  } finally {
    await t.close();
  }
});

test("past the database size, nobody new can be added (an existing name still answers)", async () => {
  const t = await start({ env: { APP_MAX_DB_MB: "1" } });
  try {
    const id = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.28" })).json.id;
    assert.equal((await t.call("POST", `/api/polls/${id}/people`, { name: "Ana" })).status, 201);
    t.store.db.exec("CREATE TABLE filler (x BLOB); INSERT INTO filler VALUES (zeroblob(1100000));");
    const r = await t.call("POST", `/api/polls/${id}/people`, { name: "Bo" });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, "capacity");
    assert.equal((await t.call("POST", `/api/polls/${id}/people`, { name: "ana" })).status, 200);
  } finally {
    await t.close();
  }
});

test("rate limit: writes per address per minute", async () => {
  const t = await start({ env: { APP_WRITES_PER_MIN: "3" } });
  try {
    const as = "198.51.100.20";
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await t.call("POST", "/api/polls", poll({ title: "" }), { as })).status);
    assert.deepEqual(codes, [400, 400, 400, 429]);
    assert.equal((await t.call("POST", "/api/polls", poll({ title: "" }), { as: "198.51.100.21" })).status, 400);
  } finally {
    await t.close();
  }
});

/** Reads server-sent events until `count` events named `name` arrived. */
async function events(url, name, count, during) {
  const ctl = new AbortController();
  const res = await fetch(url, { signal: ctl.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader();
  const got = [];
  let buf = "";
  const done = (async () => {
    while (got.length < count) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += Buffer.from(value).toString();
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (block.includes(`event: ${name}`)) got.push(JSON.parse(/data: (.*)/.exec(block)[1]));
      }
    }
  })();
  await during();
  await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  ctl.abort();
  return got;
}

test("live updates: a page hears every saved change of its poll (and only of its poll)", async () => {
  const id = await newPoll({ kind: "day", start: "2027-03-01", end: "2027-03-03" });
  const other = await newPoll();
  const as = ip();
  const got = await events(`${s.base}/api/polls/${id}/events`, "changed", 2, async () => {
    await s.call("POST", `/api/polls/${other}/people`, { name: "elsewhere" }, { as });
    const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Live" }, { as })).json.id;
    // writes that change nothing tell nobody: the same name again, a paint with no change, an empty edit
    await s.call("POST", `/api/polls/${id}/people`, { name: "live" }, { as });
    await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 0, slots: ["2027-03-01"] }, { as });
    await s.call("PATCH", `/api/polls/${id}/people/${pid}`, {}, { as });
    await s.call("POST", `/api/polls/${id}/people/${pid}/paint`, { status: 1, fill: {} }, { as });
  });
  const v = (await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.version;
  assert.deepEqual(got.map((e) => e.version), [v - 1, v], JSON.stringify({ got, v }));
});

test("live updates: limits per address, then 429 (the page falls back to polling)", async () => {
  const t = await start({ env: { APP_SSE_PER_IP: "2" } });
  try {
    const id = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.30" })).json.id;
    const open = [];
    for (let i = 0; i < 2; i++) {
      const ctl = new AbortController();
      const res = await fetch(`${t.base}/api/polls/${id}/events`, { headers: { "X-Forwarded-For": "198.51.100.31" }, signal: ctl.signal });
      assert.equal(res.status, 200);
      open.push({ ctl, res, reader: res.body.getReader() }); // kept: an unread response can be collected
    }
    assert.equal(t.hub.count, 2);
    const r = await t.call("GET", `/api/polls/${id}/events`, undefined, { as: "198.51.100.31" });
    assert.equal(r.status, 429);
    assert.equal((await t.call("GET", "/api/polls/AAAAAAAAAAAAAAAAAAAAAA/events", undefined, { as: "198.51.100.32" })).status, 404);
    open.forEach((c) => c.ctl.abort());
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(t.hub.count, 0);
  } finally {
    await t.close();
  }
});

test("live updates: closing one channel frees one place for its address, not all of them", async () => {
  const t = await start({ env: { APP_SSE_PER_IP: "2" } });
  const open = async () => {
    const ctl = new AbortController();
    const res = await fetch(`${t.base}/api/polls/${id}/events`, { headers: { "X-Forwarded-For": "198.51.100.41" }, signal: ctl.signal });
    return { ctl, res, reader: res.status === 200 ? res.body.getReader() : null };
  };
  let id;
  const kept = [];
  try {
    id = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.40" })).json.id;
    const a = await open();
    const b = await open();
    kept.push(a, b);
    assert.deepEqual([a.res.status, b.res.status], [200, 200]);
    a.ctl.abort();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(t.hub.count, 1);
    const c = await open();
    kept.push(c);
    assert.equal(c.res.status, 200, "the place freed by the closed channel");
    const d = await open();
    kept.push(d);
    assert.equal(d.res.status, 429, "two are open again: the address is at its limit");
    assert.equal(t.hub.count, 2);
  } finally {
    kept.forEach((c) => c.ctl.abort());
    await t.close();
  }
});

test("rate limiter: exactly `rate` actions per minute, then one more per 60/rate seconds", () => {
  let t = 0;
  const l = new RateLimiter(60, { now: () => t });
  for (let i = 0; i < 60; i++) assert.equal(l.take("a"), true, `action ${i + 1}`);
  assert.equal(l.take("a"), false, "the 61st in the same minute");
  assert.equal(l.take("b"), true, "another address has its own bucket");
  t += 1000;
  assert.equal(l.take("a"), true, "one back after a second");
  assert.equal(l.take("a"), false);
  const small = new RateLimiter(5, { now: () => t, maxKeys: 2 });
  small.take("x");
  small.take("y");
  small.take("z");
  assert.equal(small.buckets.size, 2, "memory is bounded");
});

test("request logs: ordinary answers (2xx, 4xx) at debug only, slow ones at warn; quota_reached only for the quota", async () => {
  const t = await start({ level: "info" });
  try {
    const as = "198.51.100.60";
    const id = (await t.call("POST", "/api/polls", poll(), { as })).json.id;
    await t.call("GET", `/api/polls/${id}`, undefined, { as });
    await t.call("GET", "/api/polls/AAAAAAAAAAAAAAAAAAAAAA", undefined, { as });
    await t.call("POST", "/api/polls", poll({ title: "" }), { as });
    await t.call("POST", `/api/polls/${id}/people`, { name: "" }, { as });
    await t.call("GET", "/healthz");
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(t.lines.map((l) => `${l.level} ${l.event}`), ["info poll_created"], "at info, no request line and no quota_reached");
  } finally {
    await t.close();
  }
  // the same at debug: each request is one debug line
  const from = s.lines.length;
  await s.call("GET", "/api/polls/AAAAAAAAAAAAAAAAAAAAAA", undefined, { as: ip() });
  await s.call("POST", "/api/polls", poll({ title: "" }), { as: ip() });
  await new Promise((r) => setTimeout(r, 50));
  const http = s.lines.slice(from).filter((l) => l.event === "http");
  assert.deepEqual(http.map((l) => [l.level, l.status]), [["debug", 404], ["debug", 400]]);
  assert.ok(!s.lines.slice(from).some((l) => l.event === "quota_reached"));
  // a request over 1 s: one warn line
  let clockMs = 0;
  const slow = await start({ level: "info", now: () => (clockMs += 1100) });
  try {
    await slow.call("GET", "/api/quota", undefined, { as: "198.51.100.61" });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(slow.lines.map((l) => [l.level, l.event, l.msg, l.route]), [["warn", "http", "slow request", "/api/quota"]]);
  } finally {
    await slow.close();
  }
});

test("/healthz with the database unreachable: 503, logged at error", async () => {
  const totals = s.store.totals;
  s.store.totals = () => {
    throw new Error("database is locked");
  };
  const from = s.lines.length;
  try {
    const r = await s.call("GET", "/healthz");
    assert.equal(r.status, 503);
    assert.deepEqual(r.json, { status: "error", db: "unreachable" });
  } finally {
    s.store.totals = totals;
  }
  await new Promise((r) => setTimeout(r, 50));
  const errors = s.lines.slice(from).filter((l) => l.level === "error");
  assert.deepEqual(errors.map((l) => [l.route, l.status, l.err.message]), [["/healthz", 503, "database is locked"]]);
});

test("an unexpected error answers 500 internal and is logged at error with the route, never the URL", async () => {
  const id = await newPoll();
  const view = s.store.view;
  s.store.view = () => {
    throw new TypeError(`boom while reading ${id}`);
  };
  const from = s.lines.length;
  let r;
  try {
    r = await s.call("GET", `/api/polls/${id}`);
  } finally {
    s.store.view = view;
  }
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { error: "internal" });
  await new Promise((done) => setTimeout(done, 50)); // the line is written when the response closes
  const errors = s.lines.slice(from).filter((l) => l.level === "error");
  assert.equal(errors.length, 1, JSON.stringify(s.lines.slice(from)));
  const [line] = errors;
  assert.equal(line.status, 500);
  assert.equal(line.route, "/api/polls/:id");
  assert.equal(line.err.type, "TypeError");
  assert.ok(!JSON.stringify(line).includes(id), "the poll id is hidden");
  assert.match(line.err.message, /<hidden>/);
  assert.equal((await s.call("GET", `/api/polls/${id}`)).status, 200, "the next request is served");
});

test("live updates: limits per poll and in total", async () => {
  const t = await start({ env: { APP_SSE_PER_POLL: "2", APP_SSE_TOTAL: "3" } });
  const open = [];
  const listen = async (id, ip) => {
    const ctl = new AbortController();
    const res = await fetch(`${t.base}/api/polls/${id}/events`, { headers: { "X-Forwarded-For": ip }, signal: ctl.signal });
    // keep the response and a reader on its body: an unread response can be collected, which closes the stream
    if (res.status === 200) open.push({ ctl, res, reader: res.body.getReader() });
    else await res.body?.cancel();
    return res.status;
  };
  try {
    const a = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.40" })).json.id;
    const b = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.41" })).json.id;
    const c = (await t.call("POST", "/api/polls", poll(), { as: "198.51.100.42" })).json.id;
    assert.equal(await listen(a, "198.51.100.50"), 200);
    assert.equal(await listen(a, "198.51.100.51"), 200);
    assert.equal(await listen(a, "198.51.100.52"), 429, "a third page on the same poll");
    assert.equal(await listen(b, "198.51.100.53"), 200);
    assert.equal(t.hub.count, 3);
    assert.equal(await listen(c, "198.51.100.54"), 429, "past the total");
    assert.ok(t.lines.some((l) => l.event === "sse_refused"));
  } finally {
    open.forEach((x) => x.ctl.abort());
    await t.close();
  }
});

test("pages, headers and refusals", async () => {
  const id = await newPoll();
  for (const path of ["/", "/new", `/p/${id}`]) {
    const r = await s.call("GET", path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get("content-type"), /text\/html/);
    assert.match(r.headers.get("content-security-policy"), /default-src 'self'.*script-src 'self'/);
    assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  }
  for (const path of ["/.env", "/.git/config", "/p/short", "/server/app.js", "/api/nothing"]) {
    assert.equal((await s.call("GET", path)).status, 404, path);
  }
  assert.equal((await s.call("PUT", `/api/polls/${id}`, {})).status, 405);
  assert.equal((await s.call("POST", "/", {})).status, 405);
  // an API route that exists for another method: 405, also for GET (not the 404 of an unknown route)
  for (const path of ["/api/polls", `/api/polls/${id}/people`, `/api/polls/${id}/people/1`, `/api/polls/${id}/people/1/paint`]) {
    const r = await s.call("GET", path);
    assert.equal(r.status, 405, path);
    assert.equal(r.json.error, "method_not_allowed", path);
  }
  assert.equal((await s.call("DELETE", "/api/quota")).json.error, "method_not_allowed");
  assert.equal((await s.call("POST", "/healthz", {})).status, 405);
  const h = await s.call("GET", "/healthz");
  assert.equal(h.json.status, "ok");
  assert.equal(h.json.db, "ok");
  assert.equal(h.json.index, true);
  assert.equal(typeof h.json.polls, "number");
});

test("every answer carries the security headers by their literal value; the CSP has no unsafe-inline", async () => {
  const id = await newPoll();
  const expected = {
    "x-robots-tag": "noindex, nofollow",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  };
  // pages, an API answer, a refusal, a static file and /healthz: the same headers on each
  for (const path of ["/", "/new", `/p/${id}`, `/api/polls/${id}`, "/api/polls/AAAAAAAAAAAAAAAAAAAAAA", "/.env", "/js/app.js", "/healthz"]) {
    const r = await s.call("GET", path);
    for (const [k, v] of Object.entries(expected)) assert.equal(r.headers.get(k), v, `${path} ${k}`);
    const csp = r.headers.get("content-security-policy");
    assert.equal(csp, CSP, path);
    assert.ok(!csp.includes("unsafe-inline") && !csp.includes("unsafe-eval"), path);
    assert.match(csp, /(^|; )default-src 'self'(;|$)/);
    assert.match(csp, /(^|; )script-src 'self'(;|$)/);
    assert.match(csp, /(^|; )style-src 'self'(;|$)/);
    assert.match(csp, /(^|; )connect-src 'self'(;|$)/);
    assert.match(csp, /(^|; )frame-ancestors 'none'(;|$)/);
  }
  const page = await s.call("GET", "/");
  assert.ok(page.text.includes("<title>datefinder</title>"));
  // robots.txt and the icon: their own types, nosniff
  const robots = await s.call("GET", "/robots.txt");
  assert.equal(robots.status, 200);
  assert.equal(robots.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.match(robots.text, /Disallow: \//);
  const icon = await s.call("GET", "/img/icon.svg");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/svg+xml");
  assert.match(icon.text, /<svg/);
  assert.equal(icon.headers.get("x-content-type-options"), "nosniff");
});

test("the request id (AGENTS.md section 11): the caller's X-Request-Id is kept, returned and logged; anything else is replaced", async () => {
  s.lines.length = 0;
  let r = await s.call("GET", "/", undefined, { headers: { "X-Request-Id": "qa-trace-1" } });
  assert.equal(r.headers.get("x-request-id"), "qa-trace-1");
  r = await s.call("GET", "/api/quota", undefined, { headers: { "X-Request-Id": "api.trace:2" } });
  assert.equal(r.headers.get("x-request-id"), "api.trace:2");
  r = await s.call("GET", "/", undefined, { headers: { "X-Request-Id": "bad id/with spaces" } });
  assert.match(r.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  r = await s.call("GET", "/");
  assert.match(r.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  await new Promise((res) => setTimeout(res, 30));
  const first = s.lines.find((l) => l.req_id === "qa-trace-1");
  assert.ok(first, "the caller's id does not reach the log line");
  assert.deepEqual({ method: first.method, route: first.route, status: first.status }, { method: "GET", route: "/", status: 200 });
  assert.ok(s.lines.some((l) => l.req_id === "api.trace:2" && l.route === "/api/quota"));
  assert.equal(requestId("abc-1"), "abc-1");
  assert.equal(requestId(["a1", "b2"]), "a1");
  assert.equal(requestId("x".repeat(128)), "x".repeat(128));
  assert.match(requestId("x".repeat(129)), /^[0-9a-f-]{36}$/);
  assert.match(requestId(undefined), /^[0-9a-f-]{36}$/);
});

test("a URL that cannot be parsed answers 400 bad_url (JSON), logged without the path", async () => {
  s.lines.length = 0;
  // `//` is a valid request target for HTTP but not a path the URL parser accepts on its own
  const { port } = new URL(s.base);
  const res = await new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "//", method: "GET" }, (r) => {
      let body = "";
      r.on("data", (c) => (body += c));
      r.on("end", () => resolve({ status: r.statusCode, body, type: r.headers["content-type"], robots: r.headers["x-robots-tag"] }));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(res.status, 400);
  assert.match(res.type, /application\/json/);
  assert.deepEqual(JSON.parse(res.body), { error: "bad_url" });
  assert.equal(res.robots, "noindex, nofollow");
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(s.lines.map((l) => [l.level, l.status, l.route]), [["debug", 400, "(invalid)"]]);
});

test("painting refuses a status that is not a whole number 0..4, and a fill that is not an object (400, never 500)", async () => {
  const id = await newPoll({ kind: "day", start: "2027-03-01", end: "2027-03-03" });
  const as = ip();
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Ana" }, { as })).json.id;
  const paint = (body) => s.call("POST", `/api/polls/${id}/people/${pid}/paint`, body, { as });
  for (const status of [2.5, "3", -1, 5, null, true]) {
    assert.deepEqual((await paint({ status, slots: ["2027-03-01"] })).json, { error: "bad_status", field: "status" }, JSON.stringify(status));
  }
  for (const body of [{ status: 1, fill: null }, { status: 1, fill: "all" }, { status: 1, slots: "2027-03-01" }]) {
    const r = await paint(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error, "bad_slots");
  }
  // nothing above was stored: still one character per day, all blank
  assert.equal((await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.people[0].answers, "000");
  assert.equal((await paint({ status: 3, slots: ["2027-03-02"] })).status, 200);
  assert.equal((await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.people[0].answers, "030");
});

test("people: a name that is not text is missing; the travel time is kept in every change record", async () => {
  const id = await newPoll({ kind: "days", length: 2, start: "2027-03-01", end: "2027-03-10", travel: "full" });
  const as = ip();
  for (const name of [5, {}, ["Ana"], true]) {
    assert.deepEqual((await s.call("POST", `/api/polls/${id}/people`, { name }, { as })).json, { error: "name_required", field: "name" }, JSON.stringify(name));
  }
  const pid = (await s.call("POST", `/api/polls/${id}/people`, { name: "Ana", travel: "half" }, { as })).json.id;
  const edit = (body) => s.call("PATCH", `/api/polls/${id}/people/${pid}`, body, { as });
  assert.deepEqual((await edit({ name: 5 })).json, { error: "name_required", field: "name" });
  // a no-op edit with a travel time set moves nothing either
  const version = (await s.call("GET", `/api/polls/${id}`, undefined, { as })).json.version;
  const records = s.store.changes(id).length;
  for (const body of [{ travel: "half" }, { name: "Ana", travel: "half" }, { name: "Ana" }]) assert.equal((await edit(body)).json.version, version, JSON.stringify(body));
  assert.equal(s.store.changes(id).length, records);
  // a rename keeps the travel time, and the record says so on both sides
  await edit({ name: "Ana B" });
  assert.deepEqual(s.store.changes(id)[0].data, { person: pid, before: { name: "Ana", travel: "half" }, after: { name: "Ana B", travel: "half" } });
  await edit({ travel: "full" });
  assert.deepEqual(s.store.changes(id)[0].data, { person: pid, before: { name: "Ana B", travel: "half" }, after: { name: "Ana B", travel: "full" } });
  await s.call("DELETE", `/api/polls/${id}/people/${pid}`, undefined, { as });
  assert.deepEqual(s.store.changes(id)[0].data, { person: pid, name: "Ana B", travel: "full", cells: {} });
});

test("quota refusal is logged once as quota_reached (info), with no address", async () => {
  const as = ip();
  for (let i = 0; i < 10; i++) await newPoll({}, as);
  const from = s.lines.length;
  assert.equal((await s.call("POST", "/api/polls", poll(), { as })).status, 429);
  await new Promise((r) => setTimeout(r, 50));
  const q = s.lines.slice(from).filter((l) => l.event === "quota_reached");
  assert.equal(q.length, 1);
  assert.equal(q[0].level, "info");
  assert.ok(!JSON.stringify(s.lines.slice(from)).includes(as));
});

test("bodies: exactly 16 KB is read, one byte more is refused", async () => {
  const as = ip();
  const sized = (bytes) => {
    const head = JSON.stringify({ ...poll(), pad: "" });
    return JSON.stringify({ ...poll(), pad: "x".repeat(bytes - Buffer.byteLength(head)) });
  };
  const exact = sized(16 * 1024);
  assert.equal(Buffer.byteLength(exact), 16384);
  let r = await s.call("POST", "/api/polls", undefined, { as, raw: exact, headers: { "Content-Type": "application/json" } });
  assert.equal(r.status, 201, r.text);
  r = await s.call("POST", "/api/polls", undefined, { as, raw: sized(16 * 1024 + 1), headers: { "Content-Type": "application/json" } });
  assert.equal(r.status, 413);
  assert.equal(r.json.error, "body_too_large");
});
