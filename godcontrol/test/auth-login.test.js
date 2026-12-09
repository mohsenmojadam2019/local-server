'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { FakeRedis } = require('./helpers/fake-redis');

const ISSUER = 'https://auth.example.test';
const RESOURCE = 'https://mcp.example.test';
const PASSWORD = 'correct-horse-battery-staple';

async function setup(t, appOptions = {}) {
  const { generateKeyPair, exportJWK, decodeJwt } = await import('jose');
  const { buildProvider } = await import('../auth/provider.mjs');
  const { AccountStore } = await import('../auth/account-store.mjs');
  const { createAuthApp, deviceFlowSources } = await import('../auth/app.mjs');
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  Object.assign(jwk, { alg: 'RS256', use: 'sig', kid: 'login-test' });
  const redis = new FakeRedis();
  const accounts = new AccountStore(redis);
  const provider = buildProvider({
    issuer: ISSUER, resource: RESOURCE, redis, accounts,
    jwks: { keys: [jwk] }, cookieKeys: ['k'.repeat(32), 'j'.repeat(32)], pages: deviceFlowSources(),
  });
  const app = createAuthApp({ provider, accounts, redis, formSecret: 'f'.repeat(40), ...appOptions });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const jar = new Map();
  async function req(path, { method = 'GET', form, json, headers = {}, ip = '203.0.113.7' } = {}) {
    const url = path.startsWith(ISSUER) ? path.slice(ISSUER.length) : path;
    const h = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'auth.example.test', 'x-forwarded-for': ip, 'accept-language': 'en', ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
    let body;
    if (form) { body = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
    if (json) { body = JSON.stringify(json); h['content-type'] = 'application/json'; }
    const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      const name = pair.slice(0, i); const value = pair.slice(i + 1);
      if (/max-age=0|expires=Thu, 01 Jan 1970/i.test(c) || value === '') jar.delete(name); else jar.set(name, value);
    }
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  const field = (html, name) => (html.match(new RegExp('name="' + name + '" value="([^"]*)"')) || [])[1];
  return { redis, accounts, provider, req, field, decodeJwt, jar };
}

test('owner signs in with username/password (case-insensitive alias) through RFC 8628 device flow', async (t) => {
  const { accounts, req, field, decodeJwt } = await setup(t);
  const created = await accounts.create({ email: 'owner@example.test', password: PASSWORD, name: 'Owner' });
  await accounts.setPrimaryEmail(created.id, 'MohsenMojadam2019@gmail.com');
  await accounts.addAlias(created.id, 'mohsenmojadm2019@gmail.com');

  const discovery = JSON.parse((await req('/.well-known/openid-configuration')).text);
  assert.ok(discovery.device_authorization_endpoint, 'device flow advertised');
  assert.ok(discovery.grant_types_supported.includes('urn:ietf:params:oauth:grant-type:device_code'));
  assert.ok(discovery.code_challenge_methods_supported.includes('S256'));
  assert.ok(discovery.registration_endpoint);

  const reg = await req('/reg', { method: 'POST', json: {
    client_name: 'GodControl Device Agent (test)', token_endpoint_auth_method: 'none',
    grant_types: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'], response_types: [], redirect_uris: [],
  } });
  assert.equal(reg.status, 201, reg.text);
  const client = JSON.parse(reg.text);

  const da = await req('/device/auth', { method: 'POST', form: {
    client_id: client.client_id, scope: 'openid profile devices:connect offline_access', resource: RESOURCE,
  } });
  assert.equal(da.status, 200, da.text);
  const device = JSON.parse(da.text);
  assert.match(device.user_code, /^[A-Z]{4}-[A-Z]{4}$/);
  assert.ok(device.verification_uri_complete.startsWith(ISSUER + '/device'));

  const pending = await req('/token', { method: 'POST', form: {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.device_code, client_id: client.client_id,
  } });
  assert.equal(JSON.parse(pending.text).error, 'authorization_pending');

  const input = await req('/device');
  assert.equal(input.status, 200);
  assert.match(input.text, /name="user_code"/);
  const confirm = await req('/device', { method: 'POST', form: { xsrf: field(input.text, 'xsrf'), user_code: device.user_code } });
  assert.equal(confirm.status, 200, confirm.text);
  assert.match(confirm.text, new RegExp(device.user_code));
  const toInteraction = await req('/device', { method: 'POST', form: {
    xsrf: field(confirm.text, 'xsrf'), user_code: field(confirm.text, 'user_code'), confirm: 'yes',
  } });
  assert.equal(toInteraction.status, 303, toInteraction.text);
  const loginPage = await req(toInteraction.location);
  assert.equal(loginPage.status, 200);
  assert.match(loginPage.text, /<form method="post"[^>]*\/login"/);
  assert.match(loginPage.text, /type="password"/);
  const uidPath = toInteraction.location.replace(ISSUER, '');

  const bad = await req(uidPath + '/login', { method: 'POST', form: { csrf: field(loginPage.text, 'csrf'), email: 'mohsenmojadm2019@gmail.com', password: 'wrong-password-123' } });
  assert.equal(bad.status, 401);
  assert.match(bad.text, /incorrect/);
  const forged = await req(uidPath + '/login', { method: 'POST', form: { csrf: 'forged', email: 'mohsenmojadm2019@gmail.com', password: PASSWORD } });
  assert.equal(forged.status, 403);

  const ok = await req(uidPath + '/login', { method: 'POST', form: { csrf: field(bad.text, 'csrf'), email: 'MohsenMojadm2019@Gmail.com', password: PASSWORD } });
  assert.equal(ok.status, 303, ok.text);
  let next = await req(ok.location);
  assert.equal(next.status, 303, next.text);
  const consent = await req(next.location);
  assert.match(consent.text, /devices:connect/);
  const consentUid = next.location.replace(ISSUER, '');
  const allowed = await req(consentUid + '/confirm', { method: 'POST', form: { csrf: field(consent.text, 'csrf') } });
  assert.equal(allowed.status, 303, allowed.text);
  next = await req(allowed.location);
  while (next.status === 303 || next.status === 302) next = await req(next.location);
  assert.equal(next.status, 200, next.text);
  assert.match(next.text, /Device authorized/);

  const token = await req('/token', { method: 'POST', form: {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.device_code, client_id: client.client_id,
  } });
  assert.equal(token.status, 200, token.text);
  const tokens = JSON.parse(token.text);
  assert.ok(tokens.refresh_token);
  const claims = decodeJwt(tokens.access_token);
  assert.equal(claims.aud, RESOURCE);
  assert.equal(claims.sub, created.id);
  assert.match(claims.scope, /devices:connect/);
});

test('one-time password setup link: hashed, single use, expiring, CSRF-protected', async (t) => {
  const { accounts, redis, req, field } = await setup(t);
  const created = await accounts.create({ email: 'owner@example.test', passwordRecord: null, name: 'Owner' });
  assert.equal(await accounts.authenticate('owner@example.test', PASSWORD), null);
  const { token } = await accounts.createPasswordSetupToken(created.id);
  for (const key of await redis.keys('*')) assert.ok(!key.includes(token), 'raw token never stored');
  for (const value of redis.values.values()) assert.ok(!value.includes(token), 'raw token never stored');

  const page = await req('/setup-password?token=' + token);
  assert.equal(page.status, 200);
  assert.match(page.text, /autocomplete="new-password"/);
  const csrf = field(page.text, 'csrf');
  assert.equal((await req('/setup-password', { method: 'POST', form: { token, csrf: 'nope', password: PASSWORD, confirm: PASSWORD } })).status, 403);
  assert.equal((await req('/setup-password', { method: 'POST', form: { token, csrf, password: PASSWORD, confirm: PASSWORD + 'x' } })).status, 400);
  assert.equal((await req('/setup-password', { method: 'POST', form: { token, csrf, password: 'short', confirm: 'short' } })).status, 400);
  const done = await req('/setup-password', { method: 'POST', form: { token, csrf, password: PASSWORD, confirm: PASSWORD } });
  assert.equal(done.status, 200, done.text);
  assert.ok((await accounts.authenticate('OWNER@example.test', PASSWORD)).id);
  const stored = await accounts.findById(created.id);
  assert.equal(stored.password.alg, 'scrypt');
  assert.ok(!JSON.stringify(stored).includes(PASSWORD));
  assert.equal((await req('/setup-password?token=' + token)).status, 410, 'single use');
  assert.equal((await req('/setup-password', { method: 'POST', form: { token, csrf, password: PASSWORD, confirm: PASSWORD } })).status, 410);

  const second = await accounts.createPasswordSetupToken(created.id, { ttlSeconds: 1 });
  const newer = await accounts.createPasswordSetupToken(created.id);
  assert.equal(await accounts.inspectPasswordSetupToken(second.token), null, 'older link revoked by a newer one');
  assert.ok(await accounts.inspectPasswordSetupToken(newer.token));
  const expiring = await accounts.createPasswordSetupToken(created.id, { ttlSeconds: 1 });
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(await accounts.inspectPasswordSetupToken(expiring.token), null, 'expired');
});

test('standalone sign-in page enforces CSRF, rate limits and account lockout', async (t) => {
  const { accounts, req, field } = await setup(t);
  await accounts.create({ email: 'owner@example.test', password: PASSWORD, name: 'Owner' });
  const page = await req('/login');
  assert.equal(page.status, 200);
  assert.match(page.text, /<form method="post" action="\/login"/);
  const fa = await req('/login?lang=fa');
  assert.match(fa.text, /dir="rtl"/);
  assert.match(fa.text, /ورود/);

  const ok = await req('/login', { method: 'POST', form: { csrf: field(fa.text, 'csrf'), email: 'owner@example.test', password: PASSWORD } });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /owner@example.test/);

  let last = await req('/login');
  for (let i = 0; i < 8; i++) {
    last = await req('/login', { method: 'POST', form: { csrf: field(last.text, 'csrf'), email: 'owner@example.test', password: 'wrong-password-' + i } });
    assert.equal(last.status, 401);
  }
  // IP+username limiter now blocks this IP, even with the correct password.
  last = await req('/login', { method: 'POST', form: { csrf: field(last.text, 'csrf'), email: 'owner@example.test', password: PASSWORD } });
  assert.equal(last.status, 429);
  // From other IPs: two more failures trip the per-account lockout (10).
  for (const ip of ['198.51.100.1', '198.51.100.2']) {
    last = await req('/login', { ip });
    last = await req('/login', { ip, method: 'POST', form: { csrf: field(last.text, 'csrf'), email: 'owner@example.test', password: 'nope-nope-nope' } });
  }
  assert.equal(last.status, 429);
  last = await req('/login', { ip: '198.51.100.3' });
  last = await req('/login', { ip: '198.51.100.3', method: 'POST', form: { csrf: field(last.text, 'csrf'), email: 'owner@example.test', password: PASSWORD } });
  assert.equal(last.status, 429, 'account locked even for correct password');
  assert.match(last.text, /locked|قفل/);
});

test('open self-registration is closed by default; OAuth dynamic client registration still works', async (t) => {
  const { registrationAllowed } = await import('../auth/app.mjs');
  assert.equal(registrationAllowed({}), false);
  assert.equal(registrationAllowed({ GODCONTROL_ALLOW_REGISTER: 'false' }), false);
  assert.equal(registrationAllowed({ GODCONTROL_ALLOW_REGISTER: 'true' }), true);

  const { redis, accounts, req } = await setup(t);
  const before = [...redis.values.keys()].filter((k) => /account/i.test(k)).length;

  const page = await req('/register');
  assert.equal(page.status, 403);
  assert.match(page.text, /sign-up is closed/i);
  assert.doesNotMatch(page.text, /name="password"/);
  const fa = await req('/register?lang=fa');
  assert.equal(fa.status, 403);
  assert.match(fa.text, /ثبت‌نام عمومی بسته است/);
  const post = await req('/register', { method: 'POST', form: { email: 'intruder@example.test', password: PASSWORD, name: 'x', csrf: 'x', return_to: '/' } });
  assert.equal(post.status, 403);
  const api = await req('/register', { method: 'POST', json: { email: 'intruder@example.test', password: PASSWORD }, headers: { accept: 'application/json' } });
  assert.equal(api.status, 403);
  assert.equal(JSON.parse(api.text).error, 'registration_closed');
  for (const p of ['/signup', '/sign-up', '/register/api']) assert.equal((await req(p, { method: 'POST', form: { email: 'a@b.test' } })).status, 403, p);
  assert.ok(!(await accounts.findByEmail('intruder@example.test')));
  assert.equal([...redis.values.keys()].filter((k) => /account/i.test(k)).length, before);

  // Standalone login page does not link to sign-up.
  const login = await req('/login');
  assert.equal(login.status, 200);
  assert.doesNotMatch(login.text, /\/register/);

  // OAuth DCR (ChatGPT connector) is a different endpoint and stays open.
  const reg = await req('/reg', { method: 'POST', json: {
    client_name: 'ChatGPT (test)', token_endpoint_auth_method: 'none',
    redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  } });
  assert.equal(reg.status, 201, reg.text);
  const client = JSON.parse(reg.text);

  // The OAuth interaction sign-in page no longer offers "Create an account".
  const crypto = require('node:crypto');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const auth = await req('/auth?' + new URLSearchParams({
    client_id: client.client_id, response_type: 'code', redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    scope: 'openid profile', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: RESOURCE,
  }));
  assert.ok([302, 303].includes(auth.status), auth.status + ' ' + auth.text);
  const interaction = await req(auth.location);
  assert.equal(interaction.status, 200, interaction.text);
  assert.match(interaction.text, /name="password"/);
  assert.doesNotMatch(interaction.text, /\/register/);
});

test('GODCONTROL_ALLOW_REGISTER=true keeps the sign-up form available', async (t) => {
  const { req } = await setup(t, { allowRegister: true });
  const page = await req('/register');
  assert.equal(page.status, 200);
  assert.match(page.text, /name="password"/);
  assert.equal((await req('/signup')).status, 403);
});
