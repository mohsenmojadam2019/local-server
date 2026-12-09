'use strict';

/** Minimal in-memory Redis with TTLs, enough for the auth server and oidc adapter. */
class FakeRedis {
  constructor() { this.values = new Map(); this.sets = new Map(); this.expiry = new Map(); }
  alive(key) {
    const at = this.expiry.get(key);
    if (at && Date.now() >= at) { this.values.delete(key); this.sets.delete(key); this.expiry.delete(key); return false; }
    return this.values.has(key) || this.sets.has(key);
  }
  async ping() { return 'PONG'; }
  async set(key, value, options = {}) {
    if (options.NX && this.alive(key)) return null;
    this.values.set(key, String(value));
    if (options.EX) this.expiry.set(key, Date.now() + options.EX * 1000); else this.expiry.delete(key);
    return 'OK';
  }
  async get(key) { return this.alive(key) ? this.values.get(key) ?? null : null; }
  async getDel(key) { const v = await this.get(key); this.values.delete(key); this.expiry.delete(key); return v; }
  async del(keys) {
    if (!Array.isArray(keys)) keys = [...arguments];
    let n = 0;
    for (const key of keys) { if (this.values.delete(key) || this.sets.delete(key)) n++; this.expiry.delete(key); }
    return n;
  }
  async incr(key) { const n = Number(await this.get(key) || 0) + 1; this.values.set(key, String(n)); return n; }
  async expire(key, seconds) { if (this.values.has(key) || this.sets.has(key)) this.expiry.set(key, Date.now() + seconds * 1000); return 1; }
  async ttl(key) { const at = this.expiry.get(key); return at ? Math.ceil((at - Date.now()) / 1000) : -1; }
  async keys(pattern) {
    const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    return [...this.values.keys(), ...this.sets.keys()].filter((k) => this.alive(k) && re.test(k));
  }
  async sAdd(key, value) { const set = this.sets.get(key) || new Set(); set.add(value); this.sets.set(key, set); return 1; }
  async sRem(key, value) { return this.sets.get(key)?.delete(value) ? 1 : 0; }
  async sMembers(key) { return this.alive(key) ? [...(this.sets.get(key) || new Set())] : []; }
}

module.exports = { FakeRedis };
