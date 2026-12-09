import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;
export const SETUP_TOKEN_TTL_SECONDS = 60 * 60;
// Per-account lockout: after LOCK_THRESHOLD failures inside LOCK_WINDOW the
// account refuses even correct passwords until the window expires.
export const LOCK_THRESHOLD = 10;
export const LOCK_WINDOW_SECONDS = 15 * 60;

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(value)) && normalizeEmail(value).length <= 254;
}

export function checkPasswordStrength(password) {
  const value = String(password || '');
  if (value.length < PASSWORD_MIN_LENGTH) throw new Error('Password must be at least 12 characters');
  if (value.length > PASSWORD_MAX_LENGTH) throw new Error('Password is too long');
  if (/^(.)\1+$/.test(value)) throw new Error('Password is too weak');
  return value;
}

export async function hashPassword(password) {
  const value = checkPasswordStrength(password);
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(value, salt, 32, SCRYPT);
  return {
    alg: 'scrypt',
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
    salt: salt.toString('base64url'),
    hash: Buffer.from(derived).toString('base64url'),
  };
}

export async function verifyPassword(password, stored) {
  if (!stored?.salt || !stored?.hash) return false;
  const value = String(password || '');
  if (value.length > PASSWORD_MAX_LENGTH) return false;
  const salt = Buffer.from(stored.salt, 'base64url');
  const expected = Buffer.from(stored.hash, 'base64url');
  const params = { N: stored.N || SCRYPT.N, r: stored.r || SCRYPT.r, p: stored.p || SCRYPT.p, maxmem: SCRYPT.maxmem };
  const derived = Buffer.from(await scrypt(value, salt, expected.length, params));
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
}

// Burn comparable CPU when the account does not exist (no user enumeration by timing).
let dummyRecord;
async function dummyVerify(password) {
  dummyRecord ||= await hashPassword(crypto.randomBytes(24).toString('base64url'));
  await verifyPassword(password, dummyRecord);
  return false;
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('base64url');
}

export class AccountStore {
  constructor(redis, { prefix = 'godcontrol:account:' } = {}) {
    this.redis = redis;
    this.prefix = prefix;
  }

  emailKey(email) { return this.prefix + 'email:' + normalizeEmail(email); }
  idKey(id) { return this.prefix + 'id:' + id; }
  setupKey(tokenHash) { return this.prefix + 'setup:' + tokenHash; }
  setupIndexKey(id) { return this.prefix + 'setup-index:' + id; }
  failKey(id) { return this.prefix + 'fail:' + id; }

  async create({ email, password, name, passwordRecord }) {
    const normalized = normalizeEmail(email);
    if (!validEmail(normalized)) throw new Error('Valid email is required');
    const cleanName = String(name || '').trim().slice(0, 120);
    const id = crypto.randomUUID();
    const record = passwordRecord === null ? null : (passwordRecord || await hashPassword(password));
    const reserved = await this.redis.set(this.emailKey(normalized), id, { NX: true });
    if (reserved !== 'OK') throw new Error('Account already exists');

    const account = {
      id,
      email: normalized,
      email_verified: false,
      name: cleanName || normalized.split('@')[0],
      password: record,
      aliases: [],
      created_at: new Date().toISOString(),
      disabled: false,
    };
    try {
      await this.redis.set(this.idKey(id), JSON.stringify(account));
      return this.publicAccount(account);
    } catch (error) {
      await this.redis.del(this.emailKey(normalized));
      throw error;
    }
  }

  async save(account) {
    await this.redis.set(this.idKey(account.id), JSON.stringify(account));
    return account;
  }

  publicAccount(account) {
    if (!account) return null;
    return {
      id: account.id,
      email: account.email,
      email_verified: account.email_verified === true,
      name: account.name,
    };
  }

  async findById(id) {
    const raw = await this.redis.get(this.idKey(id));
    return raw ? JSON.parse(raw) : null;
  }

  async findByEmail(email) {
    if (!normalizeEmail(email)) return null;
    const id = await this.redis.get(this.emailKey(email));
    return id ? this.findById(id) : null;
  }

  async count() {
    const keys = await this.redis.keys(this.prefix + 'id:*');
    return keys.length;
  }

  /**
   * Make `email` the account's primary sign-in address. The previous primary
   * stays as an alias so existing logins keep working.
   */
  async setPrimaryEmail(id, email) {
    const normalized = normalizeEmail(email);
    if (!validEmail(normalized)) throw new Error('Valid email is required');
    const account = await this.findById(id);
    if (!account) throw new Error('Account not found');
    if (account.email === normalized) return account;
    await this.reserveAddress(id, normalized);
    const aliases = new Set(account.aliases || []);
    aliases.add(account.email);
    aliases.delete(normalized);
    account.aliases = [...aliases];
    account.email = normalized;
    return this.save(account);
  }

  async addAlias(id, email) {
    const normalized = normalizeEmail(email);
    if (!validEmail(normalized)) throw new Error('Valid email is required');
    const account = await this.findById(id);
    if (!account) throw new Error('Account not found');
    if (account.email === normalized || (account.aliases || []).includes(normalized)) {
      await this.reserveAddress(id, normalized);
      return account;
    }
    await this.reserveAddress(id, normalized);
    account.aliases = [...new Set([...(account.aliases || []), normalized])];
    return this.save(account);
  }

  async reserveAddress(id, normalized) {
    const reserved = await this.redis.set(this.emailKey(normalized), id, { NX: true });
    if (reserved === 'OK') return;
    const owner = await this.redis.get(this.emailKey(normalized));
    if (owner !== id) throw new Error('Email belongs to another account');
  }

  async setPassword(id, password) {
    const account = await this.findById(id);
    if (!account) throw new Error('Account not found');
    account.password = await hashPassword(password);
    account.password_changed_at = new Date().toISOString();
    account.disabled = false;
    await this.save(account);
    await this.redis.del(this.failKey(id));
    return this.publicAccount(account);
  }

  /** Returns the raw single-use token; only its SHA-256 is stored, with a TTL. */
  async createPasswordSetupToken(id, { ttlSeconds = SETUP_TOKEN_TTL_SECONDS } = {}) {
    const account = await this.findById(id);
    if (!account) throw new Error('Account not found');
    const previous = await this.redis.get(this.setupIndexKey(id));
    if (previous) await this.redis.del(this.setupKey(previous));
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() + ttlSeconds * 1000;
    await this.redis.set(this.setupKey(tokenHash), JSON.stringify({ id, expiresAt }), { EX: ttlSeconds });
    await this.redis.set(this.setupIndexKey(id), tokenHash, { EX: ttlSeconds });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  async inspectPasswordSetupToken(token) {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(String(token || ''))) return null;
    const raw = await this.redis.get(this.setupKey(hashToken(token)));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data.expiresAt || Date.now() > data.expiresAt) return null;
    const account = await this.findById(data.id);
    return account ? { account: this.publicAccount(account), expiresAt: data.expiresAt } : null;
  }

  /** Atomically consumes the token (single use) and sets the new password. */
  async consumePasswordSetupToken(token, password) {
    checkPasswordStrength(password);
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(String(token || ''))) throw new Error('Invalid or expired link');
    const key = this.setupKey(hashToken(token));
    const raw = typeof this.redis.getDel === 'function'
      ? await this.redis.getDel(key)
      : await (async () => { const v = await this.redis.get(key); if (v) await this.redis.del(key); return v; })();
    if (!raw) throw new Error('Invalid or expired link');
    const data = JSON.parse(raw);
    if (!data.expiresAt || Date.now() > data.expiresAt) throw new Error('Invalid or expired link');
    await this.redis.del(this.setupIndexKey(data.id));
    return this.setPassword(data.id, password);
  }

  async isLocked(id) {
    const count = Number(await this.redis.get(this.failKey(id)) || 0);
    return count >= LOCK_THRESHOLD;
  }

  async recordFailure(id) {
    const count = await this.redis.incr(this.failKey(id));
    if (count === 1) await this.redis.expire(this.failKey(id), LOCK_WINDOW_SECONDS);
    return count;
  }

  /**
   * Returns { account } on success, { locked: true } when the account is
   * temporarily locked, or null for wrong credentials (no enumeration).
   */
  async verifyCredentials(email, password) {
    const account = await this.findByEmail(email);
    if (!account || account.disabled || !account.password) {
      await dummyVerify(password);
      return null;
    }
    if (await this.isLocked(account.id)) return { locked: true };
    if (!await verifyPassword(password, account.password)) {
      const count = await this.recordFailure(account.id);
      return count >= LOCK_THRESHOLD ? { locked: true } : null;
    }
    await this.redis.del(this.failKey(account.id));
    return { account: this.publicAccount(account) };
  }

  async authenticate(email, password) {
    const result = await this.verifyCredentials(email, password);
    return result?.account || null;
  }
}
