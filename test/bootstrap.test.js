// The bootstrap server through real HTTP: page, health with a real write to the data directory, refusals, logs.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { createApp } from "../server/app.js";
import { createLogger } from "../server/log.js";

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
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(await r.text(), /datefinder/);
  assert.equal((await fetch(base + "/robots.txt")).status, 200);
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
      assert.ok(lines.some((l) => l.level === "error" && l.status === 503), "a 503 is logged at error");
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
