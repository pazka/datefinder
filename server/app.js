/**
 * Bootstrap server (BRIEF D25, before v0.1 of the app): one placeholder page, /healthz with a real
 * write to the data volume, JSON logs. It proves the box contract end to end (image, hardening, volume,
 * route, deploy, smoke) so the box can register and deploy the app before its first full release.
 * No API, no user data. The real app replaces this file.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { errField } from "./log.js";

export const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "X-Robots-Tag": "noindex, nofollow",
};

/** Requests slower than this are logged at warn (hosh-management AGENTS.md section 11). */
export const SLOW_MS = 1000;

/** The request id: the caller's `X-Request-Id` when it is a plain token, else a new one. */
export function requestId(header) {
  const v = Array.isArray(header) ? header[0] : header;
  return typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v) ? v : randomUUID();
}

const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/robots.txt": ["robots.txt", "text/plain; charset=utf-8"],
  "/img/icon.svg": ["img/icon.svg", "image/svg+xml"],
};

/** Writes and removes a probe file: the data volume is mounted and writable. */
export function dataWritable(dataDir) {
  const probe = join(dataDir, `.healthz-${process.pid}`);
  try {
    writeFileSync(probe, "ok");
    const ok = readFileSync(probe, "utf8") === "ok";
    rmSync(probe, { force: true });
    return ok;
  } catch {
    return false;
  }
}

export function createApp({ staticDir, dataDir, log, now = () => performance.now() }) {
  const files = new Map(Object.entries(FILES).map(([path, [file, type]]) => [path, { body: readFileSync(join(staticDir, file)), type }]));
  return function handle(req, res) {
    const start = now();
    const reqId = requestId(req.headers["x-request-id"]);
    let route = "(other)";
    res.setHeader("X-Request-Id", reqId);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const send = (status, body, type = "application/json; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    res.on("close", () => {
      const durMs = Math.round(now() - start);
      const fields = { req_id: reqId, method: req.method, route, status: res.statusCode, dur_ms: durMs };
      if (res.statusCode >= 500) log.error("http", "server error", fields);
      else if (durMs > SLOW_MS) log.warn("http", "slow request", fields);
      else log.debug("http", "request", fields);
    });
    try {
      let pathname;
      try {
        pathname = new URL(req.url, "http://local").pathname;
      } catch {
        return send(400, { error: "bad_url" });
      }
      if (pathname === "/healthz") {
        route = "/healthz";
        if (req.method !== "GET" && req.method !== "HEAD") return send(405, { error: "method_not_allowed" });
        const data = dataWritable(dataDir);
        return send(data ? 200 : 503, { status: data ? "ok" : "error", data: data ? "ok" : "not_writable", stage: "bootstrap" });
      }
      const f = files.get(pathname);
      if (!f) return send(404, { error: "not_found" });
      route = pathname;
      if (req.method !== "GET" && req.method !== "HEAD") return send(405, { error: "method_not_allowed" });
      return send(200, f.body, f.type);
    } catch (err) {
      log.error("request_failed", "unexpected error", { req_id: reqId, route, ...errField(err, [req.url]) });
      if (!res.headersSent) send(500, { error: "internal" });
    }
  };
}
