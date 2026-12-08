/**
 * Capability smoke run INSIDE the container after each deploy (POST_DEPLOY, argv, no shell):
 * health with the data volume written, the page with its CSP and noindex, 404 and 405. Exit 1 on any
 * failure (hosh-deploy then rolls back). Usage: node smoke.js http://127.0.0.1:8000
 */
const base = process.argv[2] || "http://127.0.0.1:8000";
const checks = [];
const check = async (name, fn) => {
  try {
    await fn();
    checks.push([name, true]);
  } catch (e) {
    checks.push([name, false, e.message]);
  }
};
const must = (cond, what) => {
  if (!cond) throw new Error(what);
};
const get = (path, init) => fetch(base + path, { ...init, signal: AbortSignal.timeout(5000) });

await check("health, data volume written", async () => {
  const r = await get("/healthz");
  const b = await r.json();
  must(r.status === 200 && b.status === "ok" && b.data === "ok", `healthz ${r.status} ${JSON.stringify(b)}`);
});
await check("page with CSP and noindex", async () => {
  const r = await get("/");
  const t = await r.text();
  must(r.status === 200 && t.includes("<title>datefinder</title>"), `page ${r.status}`);
  const csp = r.headers.get("content-security-policy") || "";
  must(/default-src 'self'/.test(csp) && !csp.includes("unsafe-inline"), "no strict CSP");
  must(r.headers.get("x-robots-tag") === "noindex, nofollow", "not noindex");
});
await check("404 for anything else, no dotfile", async () => {
  for (const p of ["/.env", "/api/polls", "/server/app.js"]) must((await get(p)).status === 404, `${p} not 404`);
});
await check("405 for a write", async () => {
  for (const method of ["POST", "DELETE"]) must((await get("/", { method })).status === 405, `${method} / not 405`);
});
for (const [name, ok, why] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}${why ? `: ${why}` : ""}`);
const failed = checks.filter((c) => !c[1]).length;
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exitCode = failed ? 1 : 0;
