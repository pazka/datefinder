/** Environment-only configuration (box contract rule 6). No owner secret: every value has a default
 *  that works on the box. The IP salt is generated once into /data/.secrets/ (rule 6). */

import { fileURLToPath } from "node:url";

function positive(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/** The variables this server reads. The startup line lists the ones that are set, never their values. */
export const CONFIG_NAMES = [
  "APP_PORT", "APP_HOST", "APP_DATA_DIR", "APP_STATIC_DIR", "APP_LOG_LEVEL", "LOG_LEVEL", "APP_VERSION",
  "APP_TRUSTED_PROXIES", "APP_BASE_URL", "APP_POLLS_PER_IP", "APP_MAX_LIVE_POLLS", "APP_MAX_DB_MB",
  "APP_WRITES_PER_MIN", "APP_READS_PER_MIN", "APP_SSE_PER_IP", "APP_SSE_PER_POLL", "APP_SSE_TOTAL", "APP_PURGE_EVERY_S",
];

export function configNamesSet(env = process.env) {
  return CONFIG_NAMES.filter((n) => env[n] !== undefined && env[n] !== "");
}

export function loadConfig(env = process.env) {
  return {
    port: positive(env, "APP_PORT", 8000),
    host: env.APP_HOST || "0.0.0.0",
    dataDir: env.APP_DATA_DIR || "/data",
    staticDir: env.APP_STATIC_DIR || fileURLToPath(new URL("../web", import.meta.url)),
    logLevel: env.APP_LOG_LEVEL || env.LOG_LEVEL || "info",
    version: env.APP_VERSION || "dev",
    trustedProxies: env.APP_TRUSTED_PROXIES ?? "127.0.0.0/8,::1/128,172.16.0.0/12",
    // BRIEF D9 / D10c
    pollsPerIp: positive(env, "APP_POLLS_PER_IP", 10),
    livePolls: positive(env, "APP_MAX_LIVE_POLLS", 5000),
    maxBytes: positive(env, "APP_MAX_DB_MB", 200) * 1024 * 1024,
    writesPerMin: positive(env, "APP_WRITES_PER_MIN", 60),
    readsPerMin: positive(env, "APP_READS_PER_MIN", 240),
    // BRIEF D23
    ssePerIp: positive(env, "APP_SSE_PER_IP", 4),
    ssePerPoll: positive(env, "APP_SSE_PER_POLL", 100),
    sseTotal: positive(env, "APP_SSE_TOTAL", 500),
    // BRIEF D10: how often the cleanup runs (it also runs at start)
    purgeEveryMs: positive(env, "APP_PURGE_EVERY_S", 3600) * 1000,
  };
}
