/**
 * Capability smoke of a running datefinder (POST_DEPLOY of deploy/hosh-deploy.conf, also run by CI in the
 * hardened container): `node /app/server/smoke.js http://127.0.0.1:8000`. Plain argv, no shell.
 * It proves more than a 200 without leaving anything behind (a created poll would use up the quota of
 * the loopback address and stay 60 days):
 *   health with the database reachable; the page, its title, its strict CSP (no unsafe-inline) and
 *   noindex (DEPLOY.md §3a, the checks of every release); the app's scripts and
 *   style; the API parses and validates a body (a refused creation) and answers 404 for an unknown
 *   poll and its live channel; then a write round-trip in the real database file, rolled back.
 * Exit 0 when every check passes, 1 otherwise (hosh-deploy then rolls back).
 */

import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const base = (process.argv[2] || "http://127.0.0.1:8000").replace(/\/$/, "");
const dataDir = process.env.APP_DATA_DIR || "/data";
let failed = 0;

async function check(what, fn) {
  try {
    await fn();
    console.log(`ok    ${what}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${what}: ${e.message}`);
  }
}
const must = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const get = (path, init) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });

await check("healthz: ok, database reachable, page present", async () => {
  const r = await get("/healthz");
  const b = await r.json();
  must(r.status === 200 && b.status === "ok" && b.db === "ok" && b.index === true, JSON.stringify(b));
});

await check("page: html, title, strict CSP (no unsafe-inline), noindex", async () => {
  const r = await get("/");
  const html = await r.text();
  const csp = r.headers.get("content-security-policy") || "";
  must(r.status === 200 && /text\/html/.test(r.headers.get("content-type")), `status ${r.status}`);
  must(html.includes("<title>datefinder</title>"), "no <title>datefinder</title>");
  must(/default-src 'self'/.test(csp), "no CSP");
  must(!csp.includes("unsafe-inline"), "the CSP allows unsafe-inline");
  must(r.headers.get("x-robots-tag") === "noindex, nofollow", `X-Robots-Tag ${r.headers.get("x-robots-tag")}`);
  must(html.includes('src="/js/app.js"') && html.includes('href="/css/app.css"'), "page does not load the app");
});

await check("scripts and style served, compressed", async () => {
  for (const p of ["/js/app.js", "/js/model.js", "/js/i18n.js", "/css/app.css"]) {
    const r = await get(p, { headers: { "Accept-Encoding": "br, gzip" } });
    await r.arrayBuffer();
    must(r.status === 200, `${p}: ${r.status}`);
  }
});

await check("API: a body is parsed and validated (creation refused, nothing stored)", async () => {
  const r = await get("/api/polls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "day", title: "" }) });
  const b = await r.json();
  must(r.status === 400 && b.error === "title_required", JSON.stringify(b));
});

await check("API: unknown poll and its live channel are 404", async () => {
  const r = await get("/api/polls/AAAAAAAAAAAAAAAAAAAAAA");
  must(r.status === 404 && (await r.json()).error === "poll_not_found", `status ${r.status}`);
  const e = await get("/api/polls/AAAAAAAAAAAAAAAAAAAAAA/events");
  await e.arrayBuffer();
  must(e.status === 404, `events ${e.status}`);
});

await check("refusals: dotfiles 404, wrong method 405", async () => {
  const a = await get("/.env");
  await a.arrayBuffer();
  must(a.status === 404, `/.env ${a.status}`);
  const b = await get("/", { method: "DELETE" });
  await b.arrayBuffer();
  must(b.status === 405, `DELETE / ${b.status}`);
});

await check("database: write round-trip in the real file (rolled back)", async () => {
  const db = new DatabaseSync(join(dataDir, "datefinder.sqlite3"));
  try {
    db.exec("PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE");
    db.prepare("INSERT INTO polls (id, settings, created_at, updated_at) VALUES ('smoke-check', '{}', 0, 0)").run();
    const row = db.prepare("SELECT id FROM polls WHERE id = 'smoke-check'").get();
    db.exec("ROLLBACK");
    must(row?.id === "smoke-check", "row not read back");
    must(!db.prepare("SELECT id FROM polls WHERE id = 'smoke-check'").get(), "rollback left a row");
  } finally {
    db.close();
  }
});

console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
