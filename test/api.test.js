import { test } from "node:test";
import assert from "node:assert/strict";

import { api, ApiError, WRITE_TIMEOUT_MS } from "../web/js/api.js";

/** Replaces the global fetch for one test; `impl(path, init)` answers. */
function fakeFetch(t, impl) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = (path, init) => {
    calls.push({ path, init });
    return impl(path, init);
  };
  t.after(() => { globalThis.fetch = real; });
  return calls;
}

// a time limit that is never reached must fail the test, not hold the runner
const LIMIT = { timeout: 10000 };

const ok = (json) => Promise.resolve(new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } }));

test("a write works on a browser without AbortSignal.timeout (Safari before 16)", LIMIT, async (t) => {
  const had = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  delete AbortSignal.timeout;
  t.after(() => { if (had) Object.defineProperty(AbortSignal, "timeout", had); });
  const calls = fakeFetch(t, () => ok({ version: 3 }));
  assert.deepEqual(await api.paint("p", "q", { status: 1, slots: ["2027-01-13"] }), { version: 3 });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal instanceof AbortSignal, "the write has no time limit");
});

test("a write with no answer gives up after the time limit, as a network failure", LIMIT, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fakeFetch(t, (path, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  const pending = api.addPerson("p", "Zoe");
  let settled = false;
  pending.catch(() => {}).finally(() => { settled = true; });
  t.mock.timers.tick(WRITE_TIMEOUT_MS - 1);
  await new Promise((r) => setImmediate(r)); // every pending promise has run by then
  assert.equal(settled, false, "the write gave up before the time limit");
  t.mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, true, "the write did not give up at the time limit");
  await assert.rejects(pending, (e) => e instanceof ApiError && e.status === 0 && e.code === "network");
});

test("the time limit also covers the body: headers in time, then a body that never ends", LIMIT, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // as a real fetch: aborting the signal makes the pending body read reject
  fakeFetch(t, (path, init) => Promise.resolve({
    ok: true,
    status: 200,
    json: () => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  }));
  const pending = api.paint("p", "q", { status: 1, slots: ["2027-01-13"] });
  let settled = false;
  pending.catch(() => {}).finally(() => { settled = true; });
  await new Promise((r) => setImmediate(r)); // the headers are in
  t.mock.timers.tick(WRITE_TIMEOUT_MS - 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, "the write gave up before the time limit");
  t.mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, true, "a body that never ends is not limited: the time limit stopped at the headers");
  await assert.rejects(pending, (e) => e instanceof ApiError && e.status === 0 && e.code === "network");
});

test("a write that fails at once leaves no timer behind", LIMIT, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = fakeFetch(t, () => Promise.reject(new TypeError("Failed to fetch")));
  await assert.rejects(api.addPerson("p", "Zoe"), (e) => e instanceof ApiError && e.code === "network");
  t.mock.timers.tick(WRITE_TIMEOUT_MS);
  assert.equal(calls[0].init.signal.aborted, false, "the time limit still fired after the failure");
});

test("an answer with an empty body still counts as answered", LIMIT, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = fakeFetch(t, () => Promise.resolve(new Response(null, { status: 200 })));
  assert.equal(await api.deletePerson("p", "q"), null);
  t.mock.timers.tick(WRITE_TIMEOUT_MS);
  assert.equal(calls[0].init.signal.aborted, false, "the time limit still fired after the answer");
});

test("an answered write leaves no timer behind; a read has no time limit", LIMIT, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = fakeFetch(t, () => ok({}));
  await api.settings("p", { title: "x" });
  t.mock.timers.tick(WRITE_TIMEOUT_MS);
  assert.equal(calls[0].init.signal.aborted, false, "the time limit still fired after the answer");
  await api.get("p");
  assert.equal(calls[1].init.signal, undefined);
});
