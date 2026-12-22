/** The datefinder API from the browser, and live updates (SSE, with polling when refused). */

export class ApiError extends Error {
  constructor(status, code, field) {
    super(code);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

/** A write that has no answer after this long fails ("network"): the page never waits on it for good. */
export const WRITE_TIMEOUT_MS = 20000;

async function call(method, path, body) {
  let res;
  // AbortController + setTimeout, not AbortSignal.timeout: that one is missing before Safari 16
  const ctl = method === "GET" ? null : new AbortController();
  const timer = ctl ? setTimeout(() => ctl.abort(), WRITE_TIMEOUT_MS) : null;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: ctl ? ctl.signal : undefined,
    });
  } catch {
    clearTimeout(timer);
    throw new ApiError(0, "network");
  }
  // the time limit covers the whole answer: a body that is slow to come is cut off too
  let json = null;
  let cut = false;
  try {
    json = await res.json();
  } catch {
    cut = !!ctl?.signal.aborted; // else an empty body
  } finally {
    clearTimeout(timer);
  }
  if (cut) throw new ApiError(0, "network");
  if (!res.ok) throw new ApiError(res.status, json?.error || "other", json?.field);
  return json;
}

export const api = {
  quota: () => call("GET", "/api/quota"),
  create: (settings) => call("POST", "/api/polls", settings),
  get: (id) => call("GET", `/api/polls/${id}`),
  settings: (id, patch) => call("PATCH", `/api/polls/${id}`, patch),
  addPerson: (id, name) => call("POST", `/api/polls/${id}/people`, { name }),
  editPerson: (id, pid, patch) => call("PATCH", `/api/polls/${id}/people/${pid}`, patch),
  deletePerson: (id, pid) => call("DELETE", `/api/polls/${id}/people/${pid}`),
  paint: (id, pid, body) => call("POST", `/api/polls/${id}/people/${pid}/paint`, body),
};

/**
 * Calls `onChange(version)` whenever the poll changes on the server: SSE while the server accepts the
 * channel, else a check every 30 s; also when the page comes back into view (BRIEF D7c, D23).
 */
export function watch(id, onChange) {
  let es = null;
  let timer = null;
  let stopped = false;
  const poll = () => {
    if (!timer) timer = setInterval(() => onChange(null), 30000);
  };
  const open = () => {
    if (stopped || typeof EventSource === "undefined") return poll();
    es = new EventSource(`/api/polls/${id}/events`);
    es.addEventListener("changed", (e) => {
      try {
        onChange(JSON.parse(e.data).version);
      } catch { /* ignore */ }
    });
    es.onerror = () => {
      // closed for good (refused, 429/404): fall back to polling; otherwise the browser reconnects
      if (es.readyState === EventSource.CLOSED) poll();
    };
  };
  const visible = () => {
    if (document.visibilityState === "visible") onChange(null);
  };
  document.addEventListener("visibilitychange", visible);
  open();
  return () => {
    stopped = true;
    es?.close();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", visible);
  };
}
