// A real datefinder HTTP server on a free port, in this process, with an in-memory database.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { Hub, RateLimiter, trustedProxies } from "../server/guard.js";
import { createLogger } from "../server/log.js";
import { loadStatic } from "../server/static.js";
import { Store } from "../server/store.js";

export const WEB = fileURLToPath(new URL("../web", import.meta.url));

export async function start({ env = {}, clock, now, hubOptions, level = "debug" } = {}) {
  const config = loadConfig({ APP_STATIC_DIR: WEB, APP_VERSION: "v9.9.9", ...env });
  const lines = [];
  const out = { write: (s) => lines.push(...s.trim().split("\n").map((l) => JSON.parse(l))) };
  const log = createLogger(level, out, { version: config.version });
  const store = new Store(":memory:", { pollsPerIp: config.pollsPerIp, livePolls: config.livePolls, maxBytes: config.maxBytes });
  const hub = new Hub({ perIp: config.ssePerIp, perPoll: config.ssePerPoll, total: config.sseTotal, ...hubOptions });
  const app = createApp({
    config,
    store,
    staticFiles: await loadStatic(config.staticDir),
    log,
    salt: Buffer.from("test-salt"),
    proxies: trustedProxies(config.trustedProxies),
    reads: new RateLimiter(config.readsPerMin),
    writes: new RateLimiter(config.writesPerMin),
    hub,
    ...(clock ? { clock } : {}),
    ...(now ? { now } : {}),
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  /** fetch + JSON; `as` sets X-Forwarded-For (the test peer 127.0.0.1 is a trusted proxy). */
  const call = async (method, path, body, { as, headers = {}, raw } = {}) => {
    const h = { ...headers };
    if (as) h["X-Forwarded-For"] = as;
    if (body !== undefined && !raw) h["Content-Type"] = "application/json";
    const res = await fetch(base + path, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, json, text };
  };
  const close = () => {
    hub.closeAll();
    server.closeAllConnections?.();
    return new Promise((r) => server.close(() => { store.close(); r(); }));
  };
  return { base, call, close, store, hub, lines, config };
}

export const poll = (over = {}) => ({
  title: "Ski trip",
  description: "Where: the Alps\nBring boots",
  kind: "days",
  length: 3,
  precision: "day",
  start: "2027-01-04",
  end: "2027-02-28",
  weekdays: "1111111",
  travel: "half",
  ...over,
});
