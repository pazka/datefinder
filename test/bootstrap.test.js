// The bootstrap server through real HTTP: page, health with a real write to the data directory, refusals, logs.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { createApp, requestId, SLOW_MS } from "../server/app.js";
import { createLogger } from "../server/log.js";

// the log line format of hosh-management AGENTS.md section 11
function checkFormat(line) {
  assert.match(line.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(["debug", "info", "warn", "error"].includes(line.level));
  assert.equal(line.service, "datefinder");
  assert.equal(line.version, "v0.0.0");
  assert.match(line.event, /^[a-z][a-z0-9_]*$/);
  assert.equal(typeof line.msg, "string");
}

const WEB = fileURLToPath(new URL("../web", import.meta.url));
let dir, server, base;
const lines = [];
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "datefinder-boot-"));
  const log = createLogger("debug", { write: (s) => lines.push(JSON.parse(s)) }, { version: "v0.0.0" });
  server = createServer(createApp({ staticDir: WEB, dataDir: dir, log }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("the page, with the security headers", async () => {
  const r = await fetch(base + "/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
  assert.doesNotMatch(r.headers.get("content-security-policy"), /unsafe-inline/);
  // literal values, so a header dropped from the server's list fails here
  const expected = {
    "x-robots-tag": "noindex, nofollow",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
    "cache-control": "no-store",
  };
  for (const [k, v] of Object.entries(expected)) assert.equal(r.headers.get(k), v, k);
  const html = await r.text();
  assert.match(html, /<title>datefinder<\/title>/);
  assert.match(html, /coming very soon/);
  const robots = await fetch(base + "/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get("content-type"), /text\/plain/);
  const icon = await fetch(base + "/img/icon.svg");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/svg+xml");
  assert.match(await icon.text(), /<svg/);
  assert.equal(icon.headers.get("x-content-type-options"), "nosniff");
});

test("healthz writes to the data directory; 503 when it cannot", async () => {
  let r = await fetch(base + "/healthz");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: "ok", data: "ok", stage: "bootstrap" });
  if (process.getuid?.() !== 0) {
    chmodSync(dir, 0o500);
    try {
      r = await fetch(base + "/healthz");
      assert.equal(r.status, 503);
      assert.equal((await r.json()).data, "not_writable");
      await new Promise((r) => setTimeout(r, 30));
      const err = lines.find((l) => l.level === "error" && l.status === 503);
      assert.ok(err, "a 503 is logged at error");
      checkFormat(err);
      assert.equal(err.event, "http");
      assert.equal(err.route, "/healthz");
      assert.equal(err.method, "GET");
      assert.equal(typeof err.dur_ms, "number");
      assert.match(err.req_id, /^[0-9a-f-]{36}$/);
    } finally {
      chmodSync(dir, 0o700);
    }
  }
});

test("anything else is 404, a write is 405; requests are logged at debug only, with no path", async () => {
  lines.length = 0;
  for (const p of ["/.env", "/api/polls", "/server/app.js", "/web/index.html"]) assert.equal((await fetch(base + p)).status, 404, p);
  assert.equal((await fetch(base + "/", { method: "POST" })).status, 405);
  assert.equal((await fetch(base + "/healthz", { method: "DELETE" })).status, 405);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(lines.length > 0);
  for (const l of lines) {
    assert.equal(l.level, "debug");
    assert.ok(!JSON.stringify(l).includes("/server/app.js"), "a path reached the log");
  }
});

test("the request id: the caller's X-Request-Id is kept (and returned), anything else is replaced", async () => {
  lines.length = 0;
  let r = await fetch(base + "/", { headers: { "X-Request-Id": "qa-trace-1" } });
  assert.equal(r.headers.get("x-request-id"), "qa-trace-1");
  r = await fetch(base + "/", { headers: { "X-Request-Id": "bad id/with spaces" } });
  assert.match(r.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  r = await fetch(base + "/");
  assert.match(r.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  await new Promise((res) => setTimeout(res, 30));
  const first = lines.find((l) => l.req_id === "qa-trace-1");
  assert.ok(first, "the caller's id reaches the log line");
  checkFormat(first);
  assert.deepEqual(
    { method: first.method, route: first.route, status: first.status, dur_ms: typeof first.dur_ms },
    { method: "GET", route: "/", status: 200, dur_ms: "number" },
  );
  assert.equal(requestId(["a1", "b2"]), "a1");
  assert.match(requestId("x".repeat(129)), /^[0-9a-f-]{36}$/);
});

test("a request slower than 1 s is logged at warn, with its duration", async () => {
  const out = [];
  const log = createLogger("info", { write: (s) => out.push(JSON.parse(s)) }, { version: "v0.0.0" });
  let t = 0;
  const slow = createServer(createApp({ staticDir: WEB, dataDir: dir, log, now: () => (t += SLOW_MS + 1) }));
  await new Promise((r) => slow.listen(0, "127.0.0.1", r));
  try {
    await fetch(`http://127.0.0.1:${slow.address().port}/`);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(out.length, 1);
    checkFormat(out[0]);
    assert.equal(out[0].level, "warn");
    assert.equal(out[0].event, "http");
    assert.ok(out[0].dur_ms > SLOW_MS);
  } finally {
    slow.close();
  }
  assert.equal(SLOW_MS, 1000);
});
