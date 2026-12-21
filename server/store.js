/**
 * Storage of datefinder: one SQLite file in /data (node:sqlite, no dependency).
 * Every saved change bumps the poll's `version` (live updates) and its `updated_at` (expiry, BRIEF D10)
 * and is recorded in `changes` with what it replaced (BRIEF D7b, Q39: nothing is ever lost to an
 * overwrite; the restore screen comes in v0.2).
 */

import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { BLANK, LIMITS, NO, cleanText, encodeAnswers, expandFill, normalizeSettings, slotsOf, TRAVELS } from "../web/js/model.js";

const DAY_MS = 86400000;
export const EXPIRY_MS = 60 * DAY_MS;
/** Change records kept per poll (the newest ones). */
export const CHANGES_KEPT = 300;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS polls (
  id TEXT PRIMARY KEY,
  settings TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS polls_updated ON polls (updated_at);
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY,
  poll_id TEXT NOT NULL REFERENCES polls (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  travel TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (poll_id, name_key)
);
CREATE TABLE IF NOT EXISTS cells (
  person_id INTEGER NOT NULL REFERENCES people (id) ON DELETE CASCADE,
  slot TEXT NOT NULL,
  status INTEGER NOT NULL,
  PRIMARY KEY (person_id, slot)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY,
  poll_id TEXT NOT NULL REFERENCES polls (id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_poll ON changes (poll_id, id);
CREATE TABLE IF NOT EXISTS creations (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS creations_ip ON creations (ip, at);
`;

/** An error the API turns into a 4xx/5xx answer with this code. */
export class StoreError extends Error {
  constructor(status, code, field) {
    super(code);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export const nameKey = (name) => name.normalize("NFKC").toLocaleLowerCase("en");

export function newPollId() {
  return randomBytes(16).toString("base64url"); // 128 bits: the link is the only gate (BRIEF D7, D8)
}

export class Store {
  /**
   * @param {string} file  path of the database (":memory:" in tests)
   * @param {{ pollsPerIp: number, livePolls: number, maxBytes: number, windowMs?: number }} caps
   */
  constructor(file, caps) {
    this.caps = { windowMs: EXPIRY_MS, ...caps };
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA busy_timeout = 2000;");
    this.db.exec(SCHEMA);
    this.db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '1')").run();
    const q = (sql) => this.db.prepare(sql);
    this.sql = {
      poll: q("SELECT id, settings, created_at, updated_at, version FROM polls WHERE id = ?"),
      people: q("SELECT id, name, travel FROM people WHERE poll_id = ? ORDER BY id"),
      cells: q("SELECT c.person_id, c.slot, c.status FROM cells c JOIN people p ON p.id = c.person_id WHERE p.poll_id = ?"),
      personCells: q("SELECT slot, status FROM cells WHERE person_id = ?"),
      person: q("SELECT id, name, travel FROM people WHERE id = ? AND poll_id = ?"),
      personByKey: q("SELECT id, name, travel FROM people WHERE poll_id = ? AND name_key = ?"),
      countPeople: q("SELECT COUNT(*) AS n FROM people WHERE poll_id = ?"),
      insertPoll: q("INSERT INTO polls (id, settings, created_at, updated_at) VALUES (?, ?, ?, ?)"),
      touch: q("UPDATE polls SET updated_at = ?, version = version + 1 WHERE id = ? RETURNING version"),
      setSettings: q("UPDATE polls SET settings = ? WHERE id = ?"),
      insertPerson: q("INSERT INTO people (poll_id, name, name_key, travel, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id"),
      updatePerson: q("UPDATE people SET name = ?, name_key = ?, travel = ? WHERE id = ?"),
      deletePerson: q("DELETE FROM people WHERE id = ?"),
      cell: q("SELECT status FROM cells WHERE person_id = ? AND slot = ?"),
      delCell: q("DELETE FROM cells WHERE person_id = ? AND slot = ?"),
      setCell: q("INSERT INTO cells (person_id, slot, status) VALUES (?, ?, ?) ON CONFLICT (person_id, slot) DO UPDATE SET status = excluded.status"),
      clearCell: q("DELETE FROM cells WHERE person_id = ? AND slot = ?"),
      log: q("INSERT INTO changes (poll_id, at, kind, data) VALUES (?, ?, ?, ?)"),
      trimLog: q("DELETE FROM changes WHERE poll_id = ? AND id <= (SELECT id FROM changes WHERE poll_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)"),
      creations: q("SELECT COUNT(*) AS n, MIN(at) AS first FROM creations WHERE ip = ? AND at > ?"),
      addCreation: q("INSERT INTO creations (ip, at) VALUES (?, ?)"),
      livePolls: q("SELECT COUNT(*) AS n FROM polls"),
      purgePolls: q("DELETE FROM polls WHERE updated_at < ?"),
      purgeCreations: q("DELETE FROM creations WHERE at <= ?"),
      totals: q("SELECT (SELECT COUNT(*) FROM polls) AS polls, (SELECT COUNT(*) FROM people) AS people, (SELECT COUNT(*) FROM cells) AS cells"),
    };
  }

  close() {
    this.db.close();
  }

  tx(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  bytes() {
    const pages = this.db.prepare("PRAGMA page_count").get().page_count;
    const size = this.db.prepare("PRAGMA page_size").get().page_size;
    return pages * size;
  }

  full() {
    return this.bytes() >= this.caps.maxBytes;
  }

  /** Polls this address may still create (BRIEF D9: N per rolling 2 months). */
  quota(ip, now = Date.now()) {
    const r = this.sql.creations.get(ip, now - this.caps.windowMs);
    const used = Number(r.n);
    return {
      used,
      max: this.caps.pollsPerIp,
      left: Math.max(0, this.caps.pollsPerIp - used),
      // when the oldest creation of the window stops counting
      nextAt: used >= this.caps.pollsPerIp && r.first ? Number(r.first) + this.caps.windowMs : null,
    };
  }

  createPoll(input, ip, now = Date.now()) {
    const s = normalizeSettings(input);
    if (!s.ok) throw new StoreError(400, s.error, s.field);
    return this.tx(() => {
      if (this.quota(ip, now).left <= 0) throw new StoreError(429, "quota_reached");
      if (Number(this.sql.livePolls.get().n) >= this.caps.livePolls || this.full()) throw new StoreError(503, "capacity");
      const id = newPollId();
      this.sql.insertPoll.run(id, JSON.stringify(s.value), now, now);
      this.sql.addCreation.run(ip, now);
      this.log(id, now, "create", { settings: s.value });
      return id;
    });
  }

  /** The poll with every person's answers, or null. */
  getPoll(id) {
    const row = this.sql.poll.get(String(id));
    if (!row) return null;
    const settings = JSON.parse(row.settings);
    const people = this.sql.people.all(row.id).map((p) => ({ id: Number(p.id), name: p.name, travel: p.travel || null, cells: new Map() }));
    const byId = new Map(people.map((p) => [p.id, p]));
    for (const c of this.sql.cells.all(row.id)) byId.get(Number(c.person_id))?.cells.set(c.slot, Number(c.status));
    return {
      id: row.id,
      settings,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      version: Number(row.version),
      expiresAt: Number(row.updated_at) + EXPIRY_MS,
      people,
    };
  }

  /** The poll as the API sends it: answers as one character per slot of the current settings. */
  view(id) {
    const p = this.getPoll(id);
    if (!p) return null;
    const slots = slotsOf(p.settings);
    return {
      id: p.id,
      settings: p.settings,
      version: p.version,
      updatedAt: p.updatedAt,
      expiresAt: p.expiresAt,
      people: p.people.map((x) => ({ id: x.id, name: x.name, travel: x.travel, answers: encodeAnswers(slots, x.cells) })),
    };
  }

  requirePoll(id) {
    const row = this.sql.poll.get(String(id));
    if (!row) throw new StoreError(404, "poll_not_found");
    return { ...row, settings: JSON.parse(row.settings) };
  }

  requirePerson(pollId, personId) {
    const pid = Number(personId);
    const p = Number.isSafeInteger(pid) ? this.sql.person.get(pid, String(pollId)) : null;
    if (!p) throw new StoreError(404, "person_not_found");
    return p;
  }

  log(pollId, now, kind, data) {
    this.sql.log.run(pollId, now, kind, JSON.stringify(data));
    this.sql.trimLog.run(pollId, pollId, CHANGES_KEPT);
  }

  touch(pollId, now) {
    return Number(this.sql.touch.get(now, pollId).version);
  }

  /** Title, description and settings: anyone with the link (BRIEF D7). Answers outside the new range stay stored (D21). */
  updateSettings(pollId, patch, now = Date.now()) {
    return this.tx(() => {
      const poll = this.requirePoll(pollId);
      const s = normalizeSettings(patch, poll.settings);
      if (!s.ok) throw new StoreError(400, s.error, s.field);
      const before = poll.settings;
      const replaced = this.convertParts(pollId, before, s.value, now);
      this.sql.setSettings.run(JSON.stringify(s.value), pollId);
      this.log(pollId, now, "settings", { before, after: s.value, ...(replaced.length ? { replaced } : {}) });
      return { version: this.touch(pollId, now), settings: s.value };
    });
  }

  /**
   * Precision change with answers (BRIEF D21): parts → whole day keeps the worst answered part of each
   * day; whole day → parts copies the day's status into each part. The answers of the precision being
   * left stay stored (hidden), but the precision being entered is always rebuilt from the current
   * answers, so cells kept from an earlier conversion never come back. Changing which parts a parts
   * poll has converts nothing (a part keeps its letter). Returns what it overwrote or removed, per
   * person: [{ person, before: { slot: status } }], kept in the settings change (Q39: nothing lost).
   */
  convertParts(pollId, before, after, now) {
    const toDay = before.precision !== "day" && after.precision === "day";
    const toParts = before.precision === "day" && after.precision !== "day";
    if (!toDay && !toParts) return [];
    const replaced = [];
    const order = [0, 0, 1, 2, 4]; // badness of blank, yes, maybe, if needed, no (blank parts are skipped)
    for (const p of this.sql.people.all(pollId)) {
      const cells = new Map(this.sql.personCells.all(p.id).map((c) => [c.slot, Number(c.status)]));
      const target = new Map(); // slot -> status (0 = blank: the cell is removed)
      if (toDay) {
        for (const [slot, v] of cells) {
          const [d, part] = slot.split(":");
          if (!part) {
            if (!target.has(d)) target.set(d, 0);
            continue;
          }
          if (!before.parts.includes(part)) continue;
          const cur = target.get(d) ?? 0;
          if (cur === 0 || order[v] > order[cur]) target.set(d, v);
        }
      } else {
        for (const [slot, v] of cells) {
          const [d, part] = slot.split(":");
          for (const q of after.parts) {
            const key = `${d}:${q}`;
            if (!part) target.set(key, v);
            else if (!target.has(key)) target.set(key, 0);
          }
        }
      }
      const was = {};
      for (const [slot, v] of target) {
        const old = cells.get(slot) ?? 0;
        if (old === v) continue;
        if (old) was[slot] = old;
        if (v) this.sql.setCell.run(p.id, slot, v);
        else this.sql.delCell.run(p.id, slot);
      }
      if (Object.keys(was).length) replaced.push({ person: Number(p.id), before: was });
    }
    return replaced;
  }

  /** Adds a person, or returns the one who already has this name (any case): picking a name means "this is me". */
  addPerson(pollId, input, now = Date.now()) {
    const name = cleanText(input?.name, LIMITS.name);
    if (!name) throw new StoreError(400, name === "" || typeof input?.name !== "string" ? "name_required" : "name_too_long", "name");
    const travel = input?.travel ?? null;
    if (travel !== null && !TRAVELS.includes(travel)) throw new StoreError(400, "bad_travel", "travel");
    return this.tx(() => {
      this.requirePoll(pollId);
      const existing = this.sql.personByKey.get(pollId, nameKey(name));
      if (existing) return { id: Number(existing.id), created: false, version: null };
      if (Number(this.sql.countPeople.get(pollId).n) >= LIMITS.people) throw new StoreError(409, "too_many_people");
      if (this.full()) throw new StoreError(503, "capacity");
      const id = Number(this.sql.insertPerson.get(pollId, name, nameKey(name), travel, now).id);
      this.log(pollId, now, "person_add", { person: id, name });
      return { id, created: true, version: this.touch(pollId, now) };
    });
  }

  /** Rename or change one's travel time (anyone, BRIEF D7). */
  updatePerson(pollId, personId, input, now = Date.now()) {
    return this.tx(() => {
      const poll = this.requirePoll(pollId);
      const p = this.requirePerson(pollId, personId);
      let name = p.name;
      if (input?.name !== undefined) {
        name = cleanText(input.name, LIMITS.name);
        if (!name) throw new StoreError(400, name === "" || typeof input.name !== "string" ? "name_required" : "name_too_long", "name");
        const other = this.sql.personByKey.get(pollId, nameKey(name));
        if (other && Number(other.id) !== Number(p.id)) throw new StoreError(409, "name_taken", "name");
      }
      let travel = p.travel || null;
      if (input?.travel !== undefined) {
        travel = input.travel;
        if (travel !== null && !TRAVELS.includes(travel)) throw new StoreError(400, "bad_travel", "travel");
      }
      // nothing changes (same name, same travel): no version, no record, no page reloads
      if (name === p.name && travel === (p.travel || null)) return { version: Number(poll.version), changed: false };
      this.sql.updatePerson.run(name, nameKey(name), travel, p.id);
      this.log(pollId, now, "person_edit", { person: Number(p.id), before: { name: p.name, travel: p.travel || null }, after: { name, travel } });
      return { version: this.touch(pollId, now) };
    });
  }

  /** Removes a person; their whole line is kept in the change record (Q39). */
  deletePerson(pollId, personId, now = Date.now()) {
    return this.tx(() => {
      this.requirePoll(pollId);
      const p = this.requirePerson(pollId, personId);
      const cells = Object.fromEntries(this.sql.personCells.all(p.id).map((c) => [c.slot, Number(c.status)]));
      this.sql.deletePerson.run(p.id);
      this.log(pollId, now, "person_delete", { person: Number(p.id), name: p.name, travel: p.travel || null, cells });
      return { version: this.touch(pollId, now) };
    });
  }

  /**
   * One brush stroke or quick fill (BRIEF D11): `status` 0 (eraser) .. 4 on the slots of `req`
   * ({ slots } or { fill }), `onlyBlank` to leave filled slots alone. 4 ("No") is no longer painted by
   * the page (blank = impossible, D3) but is still accepted from an older page. Records what it replaced.
   */
  paint(pollId, personId, req, now = Date.now()) {
    const status = req?.status;
    if (!Number.isInteger(status) || status < BLANK || status > NO) throw new StoreError(400, "bad_status", "status");
    return this.tx(() => {
      const poll = this.requirePoll(pollId);
      const p = this.requirePerson(pollId, personId);
      const slots = expandFill(poll.settings, req);
      if (!slots) throw new StoreError(400, "bad_slots", "slots");
      const before = {};
      for (const slot of slots) {
        const row = this.sql.cell.get(p.id, slot);
        const old = row ? Number(row.status) : BLANK;
        // an old "No" is blank now (BRIEF D3, 2026-12-21): "only blank days" fills it too
        if (req.onlyBlank && old !== BLANK && old !== NO) continue;
        if (old === status) continue;
        before[slot] = old;
        if (status === BLANK) this.sql.clearCell.run(p.id, slot);
        else this.sql.setCell.run(p.id, slot, status);
      }
      const changed = Object.keys(before).length;
      if (!changed) return { changed: 0, version: Number(poll.version) };
      this.log(pollId, now, "paint", { person: Number(p.id), status, before });
      return { changed, version: this.touch(pollId, now) };
    });
  }

  /** Last change records of a poll, newest first (the history view comes in v0.2). */
  changes(pollId, limit = 50) {
    return this.db
      .prepare("SELECT id, at, kind, data FROM changes WHERE poll_id = ? ORDER BY id DESC LIMIT ?")
      .all(pollId, limit)
      .map((r) => ({ id: Number(r.id), at: Number(r.at), kind: r.kind, data: JSON.parse(r.data) }));
  }

  /** Deletes polls without a saved change for 60 days (BRIEF D10), and creation records past the window. */
  purge(now = Date.now()) {
    return this.tx(() => {
      const polls = Number(this.sql.purgePolls.run(now - EXPIRY_MS).changes);
      const creations = Number(this.sql.purgeCreations.run(now - this.caps.windowMs).changes);
      return { polls, creations };
    });
  }

  totals() {
    const t = this.sql.totals.get();
    return { polls: Number(t.polls), people: Number(t.people), cells: Number(t.cells), bytes: this.bytes() };
  }
}
