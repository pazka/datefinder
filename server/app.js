/**
 * HTTP surface of datefinder: the front-end (web/), the JSON API under /api, live updates (SSE) and
 * /healthz. Requests are small and bounded (BRIEF D10c): bodies of at most 16 KB, JSON only, rate
 * limits per hashed address, and a poll's id (128 random bits) is the only key to it (BRIEF D7, D8).
 */

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import { errField } from "./log.js";
import { serveStatic } from "./static.js";
import { StoreError } from "./store.js";
import { clientAddress, hashAddress } from "./guard.js";

export const SLOW_MS = 1000;
export const MAX_BODY = 16 * 1024;

export function requestId(header) {
  const v = Array.isArray(header) ? header[0] : header;
  return typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v) ? v : randomUUID();
}

const ID = "([A-Za-z0-9_-]{22})";
const PID = "(\\d{1,12})";
/** API routes: [method, regexp, route template, handler name]. The template is what gets logged. */
const ROUTES = [
  ["GET", /^\/api\/quota$/, "/api/quota", "quota"],
  ["POST", /^\/api\/polls$/, "/api/polls", "create"],
  ["GET", new RegExp(`^/api/polls/${ID}$`), "/api/polls/:id", "get"],
  ["PATCH", new RegExp(`^/api/polls/${ID}$`), "/api/polls/:id", "settings"],
  ["GET", new RegExp(`^/api/polls/${ID}/events$`), "/api/polls/:id/events", "events"],
  ["POST", new RegExp(`^/api/polls/${ID}/people$`), "/api/polls/:id/people", "addPerson"],
  ["PATCH", new RegExp(`^/api/polls/${ID}/people/${PID}$`), "/api/polls/:id/people/:pid", "editPerson"],
  ["DELETE", new RegExp(`^/api/polls/${ID}/people/${PID}$`), "/api/polls/:id/people/:pid", "deletePerson"],
  ["POST", new RegExp(`^/api/polls/${ID}/people/${PID}/paint$`), "/api/polls/:id/people/:pid/paint", "paint"],
];

/** Pages of the single-page front-end: each one is index.html. */
const PAGES = [/^\/$/, /^\/new$/, new RegExp(`^/p/${ID}$`)];

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "Content-Security-Policy": CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  // a poll is reached by its link only (BRIEF D8)
  "X-Robots-Tag": "noindex, nofollow",
};

export function routeOf(method, pathname, staticFiles) {
  if (pathname === undefined) return { route: "(invalid)" };
  if (pathname === "/healthz") return { route: "/healthz" };
  for (const [m, re, route, name] of ROUTES) {
    const hit = re.exec(pathname);
    if (hit && m === method) return { route, name, params: hit.slice(1) };
  }
  for (const [, re, route] of ROUTES) if (re.test(pathname)) return { route, wrongMethod: true };
  if (pathname.startsWith("/api/")) return { route: "/api/(not found)" };
  if (PAGES.some((re) => re.test(pathname))) return { route: pathname.startsWith("/p/") ? "/p/:id" : pathname, page: true };
  if (staticFiles.has(pathname)) {
    const top = /^\/(js|css|img)\//.exec(pathname);
    return { route: top ? `/${top[1]}/*` : "/:file" };
  }
  return { route: "(not found)" };
}

function send(res, status, body, method = "GET") {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
  });
  res.end(method === "HEAD" ? undefined : data);
}

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** Reads a JSON body of at most MAX_BODY bytes; refuses anything else before reading it. */
function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers["content-type"] || "");
    if (!/^application\/json\s*(;|$)/i.test(type)) return reject(new HttpError(415, "json_only"));
    const declared = Number(req.headers["content-length"]);
    if (declared > MAX_BODY) return reject(new HttpError(413, "body_too_large"));
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch {
        reject(new HttpError(400, "bad_json"));
      }
    });
    req.on("error", reject);
  });
}

export function createApp({ config, store, staticFiles, log, salt, proxies, reads, writes, hub, now = () => performance.now(), clock = () => Date.now() }) {
  const handlers = {
    quota: async ({ ip }) => [200, store.quota(ip, clock())],
    create: async ({ req, ip }) => {
      const body = await readJson(req);
      const id = store.createPoll(body, ip, clock());
      log.info("poll_created", "a poll was created", { kind: store.getPoll(id).settings.kind });
      return [201, { id, quota: store.quota(ip, clock()) }];
    },
    get: async ({ params: [id] }) => {
      const view = store.view(id);
      if (!view) throw new StoreError(404, "poll_not_found");
      return [200, view];
    },
    settings: async ({ req, params: [id] }) => {
      const r = store.updateSettings(id, await readJson(req), clock());
      return [200, r, id, r.version];
    },
    addPerson: async ({ req, params: [id] }) => {
      const r = store.addPerson(id, await readJson(req), clock());
      return [r.created ? 201 : 200, r, id, r.version];
    },
    editPerson: async ({ req, params: [id, pid] }) => {
      const r = store.updatePerson(id, pid, await readJson(req), clock());
      return [200, { version: r.version }, id, r.changed === false ? null : r.version];
    },
    deletePerson: async ({ params: [id, pid] }) => {
      const r = store.deletePerson(id, pid, clock());
      return [200, r, id, r.version];
    },
    paint: async ({ req, params: [id, pid] }) => {
      const r = store.paint(id, pid, await readJson(req), clock());
      return [200, r, id, r.changed ? r.version : null];
    },
  };

  return function handle(req, res) {
    const start = now();
    const reqId = requestId(req.headers["x-request-id"]);
    res.setHeader("X-Request-Id", reqId);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

    let pathname;
    try {
      pathname = new URL(req.url, "http://local").pathname;
    } catch {
      pathname = undefined;
    }
    let route = "(invalid)";
    let failure = null;
    // Not every request is logged (Traefik has them): 5xx, slow answers; /healthz and SSE at debug only.
    res.on("close", () => {
      const durMs = Math.round(now() - start);
      const fields = { req_id: reqId, method: req.method, route, status: res.statusCode, dur_ms: durMs };
      if (!res.writableFinished && route !== "/api/polls/:id/events") fields.aborted = true;
      // the poll id may also appear on its own in an error message (an SQL value, say): hidden too
      const ids = (r?.params || []).filter((v) => v.length === 22);
      const extra = failure ? errField(failure, [req.url, pathname, ...ids]) : {};
      const event = failure ? "request_failed" : "http";
      if (res.statusCode >= 500) log.error(event, "server error", { ...fields, ...extra }); // /healthz 503 too
      else if (route === "/healthz" || route === "/api/polls/:id/events") log.debug(event, "request", fields);
      else if (durMs > SLOW_MS) log.warn("http", "slow request", fields);
      else log.debug("http", "request", fields);
    });

    const fail = (err) => {
      if (err instanceof StoreError || err instanceof HttpError) {
        if (err.code === "quota_reached") log.info("quota_reached", "poll creation refused: address quota used");
        if (err.code === "capacity") log.warn("capacity_reached", "write refused: global cap reached");
        return send(res, err.status, { error: err.code, ...(err.field ? { field: err.field } : {}) });
      }
      failure = err;
      if (!res.headersSent) send(res, 500, { error: "internal" });
      else res.destroy();
    };

    let r;
    try {
      r = routeOf(req.method === "HEAD" ? "GET" : req.method, pathname, staticFiles);
      route = r.route;
    } catch (err) {
      return fail(err);
    }
    if (pathname === undefined) return send(res, 400, { error: "bad_url" });

    if (route === "/healthz") {
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "method_not_allowed" });
      try {
        const t = store.totals();
        return send(
          res,
          200,
          {
            status: "ok",
            version: config.version,
            db: "ok",
            polls: t.polls,
            people: t.people,
            cells: t.cells,
            db_bytes: t.bytes,
            // flags for the box's daily report: past these caps, creation stops (BRIEF D10c)
            polls_full: t.polls >= config.livePolls,
            db_full: t.bytes >= config.maxBytes,
            sse_open: hub.count,
            index: staticFiles.has("/index.html"),
            uptime_s: Math.round(process.uptime()),
          },
          req.method,
        );
      } catch (err) {
        failure = err;
        return send(res, 503, { status: "error", db: "unreachable" }, req.method);
      }
    }

    if (r.wrongMethod) return send(res, 405, { error: "method_not_allowed" });

    if (r.name) {
      const ip = hashAddress(salt, clientAddress(req, proxies));
      const isRead = req.method === "GET" || req.method === "HEAD";
      if (!(isRead ? reads : writes).take(ip)) {
        log.warn("rate_limited", "too many requests from one address", { route, method: req.method });
        res.setHeader("Retry-After", "10");
        return send(res, 429, { error: "rate_limited" });
      }
      if (r.name === "events") {
        const [id] = r.params;
        const poll = store.getPoll(id);
        if (!poll) return send(res, 404, { error: "poll_not_found" });
        if (!hub.open(id, ip, res)) {
          log.info("sse_refused", "live channel refused: limit reached", { open: hub.count });
          return send(res, 429, { error: "too_many_channels" });
        }
        return;
      }
      handlers[r.name]({ req, ip, params: r.params })
        .then(([status, body, pollId, version]) => {
          send(res, status, body, req.method);
          if (pollId && version) hub.changed(pollId, version);
        })
        .catch(fail);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      return send(res, 405, { error: "method_not_allowed" });
    }
    try {
      const onReadError = (err) =>
        log.error("static_read_failed", "a front-end file could not be read", { req_id: reqId, route, ...errField(err, [req.url, pathname]) });
      if (!serveStatic(staticFiles, req, res, r.page ? "/index.html" : pathname, onReadError)) send(res, 404, { error: "not_found" }, req.method);
    } catch (err) {
      fail(err);
    }
  };
}
