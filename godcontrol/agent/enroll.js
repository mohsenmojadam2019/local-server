'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');
const { writeConfig, getBearerToken, defaultConfigPath } = require('./oauth');

const ISSUER = (process.env.GODCONTROL_OAUTH_ISSUER || 'https://auth.redcoweb.ir').replace(/\/$/, '');
const RESOURCE = (process.env.GODCONTROL_MCP_RESOURCE || 'https://mcp.redcoweb.ir').replace(/\/$/, '');

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function openBrowser(url) {
  const platform = process.platform;
  let child;
  try {
    if (platform === 'darwin') child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    // Do not pass OAuth URLs through cmd.exe: '&' splits query parameters in CMD.
    else if (platform === 'win32') child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true });
    else child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function hasFlag(name) { return process.argv.includes(name); }

function canOpenBrowser() {
  if (hasFlag('--no-browser') || process.env.GODCONTROL_NO_BROWSER === '1') return false;
  if (process.platform === 'linux') return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  return true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * RFC 8628 device authorization: print a URL + code, the owner signs in with
 * username/password on ANY browser (phone, laptop). Works on headless servers.
 */
async function deviceFlowEnroll(metadata) {
  const registration = await fetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'GodControl Device Agent (' + os.hostname() + ')',
      redirect_uris: [],
      response_types: [],
      token_endpoint_auth_method: 'none',
      grant_types: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
    }),
  });
  if (!registration.ok) throw new Error('OAuth client registration failed with HTTP ' + registration.status);
  const client = await registration.json();
  if (!client.client_id) throw new Error('OAuth client registration response is missing client_id');

  const authResponse = await fetch(metadata.device_authorization_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.client_id, scope: 'openid profile devices:connect offline_access', resource: RESOURCE }),
  });
  if (!authResponse.ok) throw new Error('Device authorization request failed with HTTP ' + authResponse.status);
  const device = await authResponse.json();
  if (!device.device_code || !device.user_code) throw new Error('Device authorization response is incomplete');

  const line = '='.repeat(64);
  console.log('\n' + line);
  console.log(' GodControl device sign-in / ورود دستگاه');
  console.log(' 1. Open / باز کنید:   ' + device.verification_uri);
  console.log(' 2. Enter code / کد:   ' + device.user_code);
  console.log(' 3. Sign in with your GodControl username and password.');
  if (device.verification_uri_complete) console.log(' Direct link: ' + device.verification_uri_complete);
  console.log(line + '\n');
  if (canOpenBrowser() && device.verification_uri_complete) openBrowser(device.verification_uri_complete);

  let interval = Math.max(1, Number(device.interval || 5)) * 1000;
  const deadline = Date.now() + Math.min(Number(device.expires_in || 600), 1800) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    const response = await fetch(metadata.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: device.device_code,
        client_id: client.client_id,
        resource: RESOURCE,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok && body.access_token) {
      return { client, token: body };
    }
    if (body.error === 'authorization_pending') continue;
    if (body.error === 'slow_down') { interval += 5000; continue; }
    if (body.error === 'access_denied') throw new Error('Device sign-in was cancelled in the browser');
    if (body.error === 'expired_token') break;
    throw new Error('Device token request failed: ' + (body.error || ('HTTP ' + response.status)));
  }
  throw new Error('Device sign-in code expired; run the command again');
}

async function discover() {
  const response = await fetch(ISSUER + '/.well-known/openid-configuration');
  if (!response.ok) throw new Error('OAuth discovery failed with HTTP ' + response.status);
  const metadata = await response.json();
  if (!metadata.authorization_endpoint || !metadata.token_endpoint || !metadata.registration_endpoint) {
    throw new Error('OAuth discovery metadata is incomplete');
  }
  if (!metadata.code_challenge_methods_supported?.includes('S256')) {
    throw new Error('OAuth server does not advertise PKCE S256');
  }
  return metadata;
}

async function main() {
  // An already-enrolled workstation should NEVER open a browser again just to reconnect.
  // Existing refresh credentials are used silently. --force explicitly re-enrolls.
  if (!process.argv.includes('--force') && fs.existsSync(defaultConfigPath())) {
    try {
      await getBearerToken();
      console.log('GodControl device already authorized; no browser login needed.');
      return;
    } catch (error) {
      console.error('Saved authorization unavailable:', error.message);
      console.error('No automatic browser login was started. Retry later or use --force to approve a new enrollment explicitly.');
      process.exitCode = 1;
      return;
    }
  }
  const metadata = await discover();
  if (metadata.device_authorization_endpoint && !hasFlag('--loopback')) {
    const { client, token } = await deviceFlowEnroll(metadata);
    writeConfig({
      issuer: ISSUER,
      resource: RESOURCE,
      token_endpoint: metadata.token_endpoint,
      client_id: client.client_id,
      access_token: token.access_token,
      refresh_token: token.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(token.expires_in || 3600),
    });
    console.log('GodControl device enrollment complete.');
    return;
  }
  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
  const state = base64url(crypto.randomBytes(24));
  const verifier = base64url(crypto.randomBytes(48));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());

  const callbackServer = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/callback') {
        res.writeHead(404).end('Not found');
        return;
      }
      if (url.searchParams.get('state') !== state) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Invalid state');
        rejectCode(new Error('OAuth callback state did not match'));
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Authorization was not completed');
        rejectCode(new Error('OAuth authorization failed: ' + error));
        return;
      }
      const code = url.searchParams.get('code');
      if (!code) {
        res.writeHead(400).end('Missing code');
        rejectCode(new Error('OAuth callback did not contain an authorization code'));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>GodControl connected</title><h1>GodControl device connected</h1><p>You can close this window.</p>');
      resolveCode(code);
    } catch (error) {
      rejectCode(error);
    }
  });

  await new Promise((resolve, reject) => {
    callbackServer.once('error', reject);
    callbackServer.listen(0, '127.0.0.1', resolve);
  });

  const port = callbackServer.address().port;
  const redirectUri = 'http://127.0.0.1:' + port + '/callback';

  const registration = await fetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'GodControl Device Agent (' + os.hostname() + ')',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  if (!registration.ok) {
    callbackServer.close();
    throw new Error('OAuth client registration failed with HTTP ' + registration.status);
  }
  const client = await registration.json();
  if (!client.client_id) {
    callbackServer.close();
    throw new Error('OAuth client registration response is missing client_id');
  }

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: redirectUri,
    scope: 'openid profile devices:connect offline_access',
    resource: RESOURCE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    prompt: 'consent',
  });
  const authorizeUrl = metadata.authorization_endpoint + '?' + params.toString();

  console.log('Open this URL to enroll the device:');
  console.log(authorizeUrl);
  openBrowser(authorizeUrl);

  let code;
  try {
    code = await Promise.race([
      codePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('OAuth enrollment timed out')), 10 * 60 * 1000)),
    ]);
  } finally {
    callbackServer.close();
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: client.client_id,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  const tokenResponse = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!tokenResponse.ok) throw new Error('OAuth token exchange failed with HTTP ' + tokenResponse.status);
  const token = await tokenResponse.json();
  if (!token.access_token) throw new Error('OAuth token exchange returned no access_token');

  writeConfig({
    issuer: ISSUER,
    resource: RESOURCE,
    token_endpoint: metadata.token_endpoint,
    client_id: client.client_id,
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + Number(token.expires_in || 3600),
  });

  console.log('GodControl device enrollment complete.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
