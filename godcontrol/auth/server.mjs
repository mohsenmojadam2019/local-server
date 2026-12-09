import fs from 'node:fs';
import http from 'node:http';
import { createClient } from 'redis';
import { buildProvider, RESOURCE_SCOPES } from './provider.mjs';
import { AccountStore } from './account-store.mjs';
import { createAuthApp, deviceFlowSources } from './app.mjs';

const ISSUER = String(process.env.OIDC_ISSUER || 'https://auth.redcoweb.ir').replace(/\/$/, '');
const RESOURCE = String(process.env.GODCONTROL_MCP_RESOURCE || 'https://mcp.redcoweb.ir').replace(/\/$/, '');
const HOST = process.env.OIDC_HOST || '127.0.0.1';
const PORT = Number(process.env.OIDC_PORT || 19092);
const REDIS_URL = process.env.GODCONTROL_REDIS_URL;
const JWKS_PATH = process.env.OIDC_JWKS_PATH;
const COOKIE_KEYS = String(process.env.OIDC_COOKIE_KEYS || '').split(',').map((v) => v.trim()).filter(Boolean);
const FORM_SECRET = process.env.OIDC_FORM_SECRET;

if (!REDIS_URL) throw new Error('GODCONTROL_REDIS_URL is required');
if (!JWKS_PATH) throw new Error('OIDC_JWKS_PATH is required');
if (!FORM_SECRET || FORM_SECRET.length < 32) throw new Error('OIDC_FORM_SECRET must be at least 32 characters');

const jwks = JSON.parse(fs.readFileSync(JWKS_PATH, 'utf8'));
const redis = createClient({ url: REDIS_URL });
redis.on('error', (error) => console.error('Redis error:', error.message));
await redis.connect();

const accounts = new AccountStore(redis);
const provider = buildProvider({
  issuer: ISSUER,
  resource: RESOURCE,
  redis,
  accounts,
  jwks,
  cookieKeys: COOKIE_KEYS,
  pages: deviceFlowSources(),
});
const app = createAuthApp({ provider, accounts, redis, formSecret: FORM_SECRET });

const server = http.createServer(app);
server.listen(PORT, HOST, () => {
  console.log('GodControl OAuth listening on ' + HOST + ':' + PORT);
});

async function shutdown() {
  server.close(async () => {
    try { await redis.quit(); } finally { process.exit(0); }
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

export { app, provider, redis, accounts, RESOURCE_SCOPES };
