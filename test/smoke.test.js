// The post-deploy smoke (server/smoke.js, POST_DEPLOY): its health and page checks hold the checks DEPLOY.md §3a gives
// for every release (plus the database, the page file and the app's script and style), and each fails on a server that
// breaks any one rule it checks (hosh-deploy then rolls back).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { CSP } from "../server/app.js";
import { start } from "./helpers.js";

const SMOKE = fileURLToPath(new URL("../server/smoke.js", import.meta.url));
const PAGE = "page: html, title, strict CSP (no unsafe-inline), noindex";

let dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "datefinder-smoke-"));
});
after(() => rm(dir, { recursive: true, force: true }));

/** Runs the smoke against `base`; returns its lines as { check: "ok" | "FAIL" } and its exit code. */
function smoke(base) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SMOKE, base], { env: { PATH: process.env.PATH, APP_DATA_DIR: dir } }, (err, stdout) => {
      // a line is "ok    <check>" or "FAIL  <check>: <reason>"; a check's own name may hold ": "
      const lines = stdout.split("\n");
      const checks = new Proxy({}, {
        get: (_, name) => {
          const hit = lines.find((l) => /^(ok|FAIL) /.test(l) && (l.slice(6) === name || l.slice(6).startsWith(`${name}: `)));
          return hit?.slice(0, 4).trim();
        },
      });
      resolve({ checks, code: err ? err.code : 0, stdout });
    });
  });
}

test("smoke: the page check passes on the real server", async () => {
  const s = await start();
  try {
    const { checks, stdout } = await smoke(s.base);
    assert.equal(checks[PAGE], "ok", stdout);
    assert.equal(checks["healthz: ok, database reachable, page present"], "ok", stdout);
    assert.equal(checks["refusals: dotfiles 404, wrong method 405"], "ok", stdout);
  } finally {
    await s.close();
  }
});

test("smoke: the health and page checks fail on a server that breaks any one of their rules", async () => {
  const HEALTH = "healthz: ok, database reachable, page present";
  const good = {
    health: 200,
    body: { status: "ok", db: "ok", index: true },
    page: 200,
    type: "text/html; charset=utf-8",
    csp: CSP,
    robots: "noindex, nofollow",
    html: '<!doctype html><title>datefinder</title><script type="module" src="/js/app.js"></script><link rel="stylesheet" href="/css/app.css">',
  };
  // [what is broken, the server, the expected result of the health check and of the page check]
  const cases = [
    ["nothing", good, "ok", "ok"],
    ["CSP with unsafe-inline", { ...good, csp: CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'") }, "ok", "FAIL"],
    ["no CSP at all", { ...good, csp: null }, "ok", "FAIL"],
    ["another title", { ...good, html: good.html.replace("<title>datefinder</title>", "<title>datefinder beta</title>") }, "ok", "FAIL"],
    ["a weaker X-Robots-Tag", { ...good, robots: "noindex" }, "ok", "FAIL"],
    ["the page answers 500", { ...good, page: 500 }, "ok", "FAIL"],
    ["/healthz answers 503 with an ok body", { ...good, health: 503 }, "FAIL", "ok"],
    ["/healthz says status error", { ...good, body: { ...good.body, status: "error" } }, "FAIL", "ok"],
    ["/healthz says the database is unreachable", { ...good, body: { ...good.body, db: "unreachable" } }, "FAIL", "ok"],
    ["/healthz says the page is missing", { ...good, body: { ...good.body, index: false } }, "FAIL", "ok"],
    ["the page is not HTML", { ...good, type: "text/plain; charset=utf-8" }, "ok", "FAIL"],
    ["the page does not load the script", { ...good, html: good.html.replace(' src="/js/app.js"', "") }, "ok", "FAIL"],
    ["the page does not load the style", { ...good, html: good.html.replace(' href="/css/app.css"', "") }, "ok", "FAIL"],
  ];
  for (const [what, v, health, page] of cases) {
    const fake = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(v.health, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(v.body));
      }
      const headers = { "Content-Type": v.type, "X-Robots-Tag": v.robots };
      if (v.csp) headers["Content-Security-Policy"] = v.csp;
      res.writeHead(req.url === "/" ? v.page : 404, headers);
      res.end(v.html);
    });
    await new Promise((r) => fake.listen(0, "127.0.0.1", r));
    try {
      const { checks, code, stdout } = await smoke(`http://127.0.0.1:${fake.address().port}`);
      assert.equal(checks[HEALTH], health, `${what}: health\n${stdout}`);
      assert.equal(checks[PAGE], page, `${what}: page\n${stdout}`);
      assert.equal(code, 1, "the fake server fails the other checks, so the smoke exits 1");
    } finally {
      fake.closeAllConnections?.();
      await new Promise((r) => fake.close(r));
    }
  }
});
