/**
 * Who is asking, and how often (BRIEF D9, D10c, D23). No raw IP is ever stored or logged: an address
 * becomes a salted HMAC, and an IPv6 address counts per /64 (one phone can rotate inside its /64).
 */

import { createHmac } from "node:crypto";
import { BlockList, isIP } from "node:net";

/** BlockList of the proxies whose X-Forwarded-For is trusted (box contract rule 7). */
export function trustedProxies(list) {
  const bl = new BlockList();
  for (const raw of String(list || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [addr, bits] = raw.split("/");
    const family = isIP(addr) === 6 ? "ipv6" : "ipv4";
    if (!isIP(addr)) throw new Error(`APP_TRUSTED_PROXIES: not an address: ${raw}`);
    if (bits === undefined) bl.addAddress(addr, family);
    else bl.addSubnet(addr, Number(bits), family);
  }
  return bl;
}

function unmap(addr) {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr || "");
  return m ? m[1] : addr;
}

function isTrusted(bl, addr) {
  const fam = isIP(addr);
  if (!fam) return false;
  return bl.check(addr, fam === 6 ? "ipv6" : "ipv4");
}

/**
 * The client address: the peer, or, when the peer is a trusted proxy, the right-most address of
 * X-Forwarded-For that is not a trusted proxy itself.
 */
export function clientAddress(req, bl) {
  let addr = unmap(req.socket?.remoteAddress || "");
  if (!isTrusted(bl, addr)) return addr;
  const xff = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((x) => unmap(x.trim()))
    .filter((x) => isIP(x));
  for (let i = xff.length - 1; i >= 0; i--) {
    addr = xff[i];
    if (!isTrusted(bl, addr)) return addr;
  }
  return addr;
}

/** IPv4 as is; IPv6 cut to its /64 (the first 4 groups). */
export function addressKey(addr) {
  if (isIP(addr) !== 6) return addr;
  let [head, tail = ""] = addr.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = addr.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export function hashAddress(salt, addr) {
  return createHmac("sha256", salt).update(addressKey(addr)).digest("base64url").slice(0, 22);
}

/**
 * Token buckets per key: `rate` actions per minute, bursts up to `rate`. Memory is bounded: idle
 * buckets are dropped, and past `maxKeys` the oldest key is forgotten.
 */
export class RateLimiter {
  constructor(rate, { maxKeys = 50000, now = () => Date.now() } = {}) {
    this.rate = rate;
    this.maxKeys = maxKeys;
    this.now = now;
    this.buckets = new Map();
  }

  /** true when the action is allowed (and counted). */
  take(key, cost = 1) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) this.buckets.delete(this.buckets.keys().next().value);
      b = { tokens: this.rate, at: t };
      this.buckets.set(key, b);
    } else {
      b.tokens = Math.min(this.rate, b.tokens + ((t - b.at) / 60000) * this.rate);
      b.at = t;
    }
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  sweep() {
    const t = this.now();
    for (const [k, b] of this.buckets) if (t - b.at > 120000) this.buckets.delete(k);
  }
}

/**
 * Live update channels (Server-Sent Events, BRIEF D7c, D23): at most `perIp` per address, `perPoll`
 * per poll and `total` in all; each closes after `maxAgeMs` (the browser reconnects by itself).
 */
export class Hub {
  constructor({ perIp = 4, perPoll = 100, total = 500, maxAgeMs = 10 * 60000, pingMs = 25000 } = {}) {
    Object.assign(this, { perIp, perPoll, total, maxAgeMs, pingMs });
    this.byPoll = new Map();
    this.byIp = new Map();
    this.count = 0;
  }

  /** Opens a channel on `res`, or returns false when a limit is reached. */
  open(pollId, ip, res) {
    const poll = this.byPoll.get(pollId) || new Set();
    if (this.count >= this.total || poll.size >= this.perPoll || (this.byIp.get(ip) || 0) >= this.perIp) return false;
    poll.add(res);
    this.byPoll.set(pollId, poll);
    this.byIp.set(ip, (this.byIp.get(ip) || 0) + 1);
    this.count++;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 5000\n\n");
    const ping = setInterval(() => res.write(": ping\n\n"), this.pingMs);
    const end = setTimeout(() => res.end(), this.maxAgeMs);
    ping.unref();
    end.unref();
    let closed = false;
    res.on("close", () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      clearTimeout(end);
      poll.delete(res);
      if (!poll.size) this.byPoll.delete(pollId);
      const n = (this.byIp.get(ip) || 1) - 1;
      if (n) this.byIp.set(ip, n);
      else this.byIp.delete(ip);
      this.count--;
    });
    return true;
  }

  /** Tells every open page of a poll that it changed (the page then reloads the poll). */
  changed(pollId, version) {
    for (const res of this.byPoll.get(pollId) || []) res.write(`event: changed\ndata: ${JSON.stringify({ version })}\n\n`);
  }

  closeAll() {
    for (const set of this.byPoll.values()) for (const res of set) res.end();
  }
}
