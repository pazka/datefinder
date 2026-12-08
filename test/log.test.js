// The logging standard (hosh-management AGENTS.md section 11), pinned on the real server process:
// its startup line (config names, never values), its shutdown line, and its two startup failures.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createLogger, errField } from "../server/log.js";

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
  log.error("boom", "failed", errField(new Error("cannot read /secret/path"), ["/secret/path"]));
  assert.equal(out.length, 1);
  checkFormat(out[0]);
  assert.equal(out[0].version, "v1");
  assert.equal(out[0].err.type, "Error");
  assert.equal(out[0].err.message, "cannot read <hidden>");
});

test("the server's startup and shutdown lines; at info, a normal request writes nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "datefinder-log-"));
  const port = await freePort();
  const p = run({ APP_PORT: String(port), APP_HOST: "127.0.0.1", APP_DATA_DIR: dir, APP_VERSION: "v1.2.3", APP_LOG_LEVEL: "info" });
  try {
    assert.ok(await p.until((l) => l.event === "startup"), "no startup line");
    const startup = p.lines.find((l) => l.event === "startup");
    checkFormat(startup);
    assert.equal(startup.level, "info");
    assert.equal(startup.version, "v1.2.3");
    assert.equal(startup.port, port);
    assert.equal(startup.data_dir, dir);
    assert.equal(startup.data_dir_writable, true);
    assert.deepEqual([...startup.config].sort(), ["APP_DATA_DIR", "APP_HOST", "APP_LOG_LEVEL", "APP_PORT", "APP_VERSION"]);
    // names only: no value of a setting is in the line except the data dir and port fields themselves
    assert.ok(!JSON.stringify(startup.config).includes("127.0.0.1"));

    const r = await fetch(`http://127.0.0.1:${port}/`, { headers: { "X-Request-Id": "log-test-1" } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-request-id"), "log-test-1");
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(p.lines.length, 1, "only the startup line at info");

    p.child.kill("SIGTERM");
    assert.equal(await p.exited, 0);
    const shutdown = p.lines.find((l) => l.event === "shutdown");
    assert.ok(shutdown, "no shutdown line");
    checkFormat(shutdown);
    assert.equal(shutdown.signal, "SIGTERM");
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
  assert.equal(p.lines.length, 1);
  const line = p.lines[0];
  checkFormat(line);
  assert.equal(line.event, "startup_failed");
  assert.equal(line.level, "error");
  assert.equal(line.data_dir, file);
  await rm(dir, { recursive: true, force: true });
});

test("a missing page: one error line with err, exit 1", async () => {
  const dir = await mkdtemp(join(tmpdir(), "datefinder-nopage-"));
  const p = run({ APP_PORT: String(await freePort()), APP_DATA_DIR: dir, APP_STATIC_DIR: join(dir, "no-web") });
  assert.equal(await p.exited, 1);
  assert.equal(p.lines.length, 1);
  const line = p.lines[0];
  checkFormat(line);
  assert.equal(line.event, "startup_failed");
  assert.equal(line.level, "error");
  assert.equal(line.err.type, "Error");
  assert.equal(typeof line.err.message, "string");
  await rm(dir, { recursive: true, force: true });
});
