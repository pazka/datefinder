/** datefinder server: `node server/main.js` (container: /app/server/main.js). */

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { createApp } from "./app.js";
import { configNamesSet, loadConfig } from "./config.js";
import { Hub, RateLimiter, trustedProxies } from "./guard.js";
import { createLogger, errField } from "./log.js";
import { loadStatic } from "./static.js";
import { Store } from "./store.js";

const config = loadConfig();
const log = createLogger(config.logLevel, process.stdout, { version: config.version });

/** A salt for address hashes, generated once and kept in /data/.secrets/ (box contract rule 6). */
function loadSalt(dir) {
  const file = join(dir, ".secrets", "ip-salt");
  try {
    return readFileSync(file);
  } catch {
    mkdirSync(join(dir, ".secrets"), { recursive: true, mode: 0o700 });
    const salt = randomBytes(32);
    writeFileSync(file, salt, { mode: 0o600, flag: "wx" });
    return salt;
  }
}

let store, staticFiles, salt;
try {
  salt = loadSalt(config.dataDir);
  store = new Store(join(config.dataDir, "datefinder.sqlite3"), {
    pollsPerIp: config.pollsPerIp,
    livePolls: config.livePolls,
    maxBytes: config.maxBytes,
  });
  staticFiles = await loadStatic(config.staticDir);
} catch (err) {
  log.error("startup_failed", "the data directory or the front-end could not be opened", errField(err));
  process.exit(1);
}

const reads = new RateLimiter(config.readsPerMin);
const writes = new RateLimiter(config.writesPerMin);
const hub = new Hub({ perIp: config.ssePerIp, perPoll: config.ssePerPoll, total: config.sseTotal });

/** Cleanup (BRIEF D10): runs at start and every APP_PURGE_EVERY_S (1 hour); one line at start and one at end. */
function purge() {
  const started = Date.now();
  log.info("purge_start", "deleting polls without a change for 60 days");
  try {
    const r = store.purge(started);
    log.info("purge_done", "cleanup finished", { dur_ms: Date.now() - started, polls_deleted: r.polls, creations_forgotten: r.creations });
  } catch (err) {
    log.error("purge_failed", "cleanup failed", errField(err));
  }
}
purge();
const timers = [
  setInterval(purge, config.purgeEveryMs),
  setInterval(() => {
    reads.sweep();
    writes.sweep();
  }, 60_000),
];
timers.forEach((t) => t.unref());

const server = createServer(
  createApp({ config, store, staticFiles, log, salt, proxies: trustedProxies(config.trustedProxies), reads, writes, hub }),
);
server.requestTimeout = 30 * 1000;
server.headersTimeout = 20 * 1000;
server.keepAliveTimeout = 65 * 1000;

server.listen(config.port, config.host, () => {
  const t = store.totals();
  log.info("startup", "listening", {
    port: config.port,
    data_dir: config.dataDir,
    data_dir_writable: true,
    polls: t.polls,
    db_bytes: t.bytes,
    static_files: staticFiles.size,
    log_level: config.logLevel,
    config: configNamesSet(),
  });
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    const started = Date.now();
    log.info("shutdown", "stopping", { signal, uptime_s: Math.round(process.uptime()) });
    hub.closeAll();
    server.close(() => {
      store.close();
      log.debug("shutdown_done", "server closed", { dur_ms: Date.now() - started });
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
