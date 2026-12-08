/** datefinder bootstrap server: `node server/main.js` (container: /app/server/main.js). */
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { createApp, dataWritable } from "./app.js";
import { createLogger, errField } from "./log.js";

const env = process.env;
/** Every setting this server reads; the startup line lists the ones that are set (names, never values). */
const CONFIG_NAMES = ["APP_PORT", "APP_HOST", "APP_DATA_DIR", "APP_STATIC_DIR", "APP_LOG_LEVEL", "LOG_LEVEL", "APP_VERSION"];
const version = env.APP_VERSION || "dev";
const log = createLogger(env.APP_LOG_LEVEL || env.LOG_LEVEL || "info", process.stdout, { version });
const port = Number(env.APP_PORT || 8000);
const dataDir = env.APP_DATA_DIR || "/data";
const staticDir = env.APP_STATIC_DIR || fileURLToPath(new URL("../web", import.meta.url));

if (!dataWritable(dataDir)) {
  log.error("startup_failed", "the data directory cannot be written", { data_dir: dataDir });
  process.exit(1);
}
let app;
try {
  app = createApp({ staticDir, dataDir, log });
} catch (err) {
  log.error("startup_failed", "the page could not be loaded", errField(err));
  process.exit(1);
}
const server = createServer(app);
server.listen(port, env.APP_HOST || "0.0.0.0", () => {
  log.info("startup", "listening", {
    port,
    data_dir: dataDir,
    data_dir_writable: true,
    stage: "bootstrap",
    config: CONFIG_NAMES.filter((n) => env[n] !== undefined && env[n] !== ""),
  });
});
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log.info("shutdown", "stopping", { signal });
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
