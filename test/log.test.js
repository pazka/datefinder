// The logging standard (hosh-management AGENTS.md section 11), pinned so it cannot rot: the real
// server process, its startup / shutdown / error lines, and no poll id, name or address in any line.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createLogger, errField } from "../server/log.js";
import { poll } from "./helpers.js";

const MAIN = fileURLToPath(new URL("../server/main.js", import.meta.url));

function checkFormat(line) {
  assert.match(line.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(["debug", "info", "warn", "error"].includes(line.level));
  assert.equal(line.service, "datefinder");
  assert.equal(typeof line.version, "string");
  assert.match(line.event, /^[a-z][a-z0-9_]*$/);
  assert.equal(typeof line.msg, "string");
}

const freePort = () =>
  new Promise((r) => {
    const s = netServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => r(port));
    });
  });

function run(env) {
  const child = spawn(process.execPath, ["--no-warnings", MAIN], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  const until = async (pred, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (lines.some(pred)) return true;
      await new Promise((r) => setTimeout(r, 30));
    }
    return false;
  };
  return { child, lines, exited, until };
}

test("log: levels filter; an error line carries err with the raw URL hidden", () => {
  const out = [];
  const log = createLogger("warn", { write: (s) => out.push(JSON.parse(s)) }, { version: "v1" });
  log.info("x", "dropped");
  log.error("boom", "failed", errField(new Error("cannot read /api/polls/SECRET"), ["/api/polls/SECRET"]));
  assert.equal(out.length, 1);
  checkFormat(out[0]);
  assert.equal(out[0].err.type, "Error");
  assert.equal(out[0].err.message, "cannot read <hidden>");
});

test("the server's startup, purge and shutdown lines; nothing about who or which poll", async () => {
  const dir = await mkdtemp(join(tmpdir(), "datefinder-log-"));
  const port = await freePort();
  const p = run({ APP_PORT: String(port), APP_HOST: "127.0.0.1", APP_DATA_DIR: dir, APP_VERSION: "v1.2.3", LOG_LEVEL: "debug", APP_PURGE_EVERY_S: "1" });
  try {
    assert.ok(await p.until((l) => l.event === "startup"), "no startup line");
    const startup = p.lines.find((l) => l.event === "startup");
    checkFormat(startup);
    assert.equal(startup.version, "v1.2.3");
    assert.equal(startup.port, port);
    assert.equal(startup.data_dir_writable, true);
    // the names that are set, exactly; never a value (the version is a field of its own)
    assert.deepEqual([...startup.config].sort(), ["APP_DATA_DIR", "APP_HOST", "APP_PORT", "APP_PURGE_EVERY_S", "APP_VERSION", "LOG_LEVEL"]);
    assert.ok(!JSON.stringify(startup.config).includes("127.0.0.1"));
    assert.ok(!JSON.stringify(startup).includes(dir) || startup.data_dir === dir); // the data dir path only as data_dir
    const purge = p.lines.find((l) => l.event === "purge_done");
    assert.equal(typeof purge.dur_ms, "number");
    assert.equal(purge.polls_deleted, 0);
    // the cleanup runs again on its timer, not only at start
    assert.ok(await p.until(() => p.lines.filter((l) => l.event === "purge_done").length >= 2, 4000), "the cleanup did not run again");

    const base = `http://127.0.0.1:${port}`;
    const headers = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" };
    const { id } = await (await fetch(`${base}/api/polls`, { method: "POST", headers, body: JSON.stringify(poll({ title: "Secret party" })) })).json();
    const person = await (await fetch(`${base}/api/polls/${id}/people`, { method: "POST", headers, body: JSON.stringify({ name: "Marguerite" }) })).json();
    await fetch(`${base}/api/polls/${id}/people/${person.id}/paint`, { method: "POST", headers, body: JSON.stringify({ status: 1, fill: {} }) });
    const traced = await fetch(`${base}/api/polls/${id}?x=1`, { headers: { "X-Request-Id": "log-test-1" } });
    assert.equal(traced.headers.get("x-request-id"), "log-test-1");
    await fetch(`${base}/healthz`);
    p.child.kill("SIGTERM");
    assert.equal(await p.exited, 0);
    const shutdown = p.lines.find((l) => l.event === "shutdown");
    checkFormat(shutdown);
    assert.equal(shutdown.signal, "SIGTERM");
    for (const l of p.lines) checkFormat(l);
    const all = JSON.stringify(p.lines);
    for (const secret of [id, "Marguerite", "Secret party", "198.51.100.77", "x=1"]) assert.ok(!all.includes(secret), `the log holds ${secret}`);
    const created = p.lines.find((l) => l.event === "poll_created");
    assert.equal(created.kind, "days");
    const req = p.lines.find((l) => l.event === "http" && l.route === "/api/polls/:id");
    assert.equal(req.req_id, "log-test-1", "the caller's X-Request-Id does not reach the log line");
    assert.deepEqual(Object.keys(req).sort(), ["dur_ms", "event", "level", "method", "msg", "req_id", "route", "service", "status", "ts", "version"].sort());
    assert.equal(p.lines.find((l) => l.route === "/healthz").level, "debug");
  } finally {
    p.child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
});

test("a data directory that cannot be written: one error line, exit 1", async () => {
  // a regular file where the data directory should be: nothing can be created under it
  const dir = await mkdtemp(join(tmpdir(), "datefinder-bad-"));
  const file = join(dir, "not-a-dir");
  await writeFile(file, "x");
  const p = run({ APP_PORT: String(await freePort()), APP_DATA_DIR: file });
  assert.equal(await p.exited, 1);
  const line = p.lines.find((l) => l.event === "startup_failed");
  checkFormat(line);
  assert.equal(line.level, "error");
  assert.equal(typeof line.err.message, "string");
  await rm(dir, { recursive: true, force: true });
});
