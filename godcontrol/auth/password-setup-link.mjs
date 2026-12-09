// Owner account maintenance: set the sign-in username (email) + aliases and
// print a ONE-TIME password setup link (single use, 60 min, stored hashed).
// The password itself is always chosen by the owner on that page.
//
//   GODCONTROL_REDIS_URL=... node auth/password-setup-link.mjs \
//     [--account-id ID | --id-file /etc/godcontrol/owner-id] [--email PRIMARY] [--alias A]...
import fs from 'node:fs';
import { createClient } from 'redis';
import { AccountStore, normalizeEmail } from './account-store.mjs';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const aliases = argv.flatMap((a, i) => (a === '--alias' ? [argv[i + 1]] : []));
const issuer = String(process.env.OIDC_ISSUER || 'https://auth.redcoweb.ir').replace(/\/$/, '');
const redisUrl = process.env.GODCONTROL_REDIS_URL;
if (!redisUrl) throw new Error('GODCONTROL_REDIS_URL is required');

const redis = createClient({ url: redisUrl });
await redis.connect();
try {
  const store = new AccountStore(redis);
  let id = opt('--account-id');
  if (!id && opt('--id-file')) id = fs.readFileSync(opt('--id-file'), 'utf8').trim();
  let account = id ? await store.findById(id) : null;
  const primary = opt('--email') ? normalizeEmail(opt('--email')) : null;
  if (!account && primary) account = await store.findByEmail(primary);
  if (!account && primary && !id) {
    const created = await store.create({ email: primary, passwordRecord: null, name: opt('--name') || 'GodControl Owner' });
    account = await store.findById(created.id);
  }
  if (!account) throw new Error('Account not found');
  if (primary) account = await store.setPrimaryEmail(account.id, primary);
  for (const alias of aliases) account = await store.addAlias(account.id, alias);
  const { token, expiresAt } = await store.createPasswordSetupToken(account.id);
  console.log(JSON.stringify({
    ok: true,
    account_id: account.id,
    email: account.email,
    aliases: account.aliases || [],
    has_password: Boolean(account.password),
    expires_at: expiresAt,
    setup_url: issuer + '/setup-password?token=' + token,
  }));
} finally {
  await redis.quit();
}
