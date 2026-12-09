'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { WebSocket } = require('ws');

function open(url, headers) {
  const ws = new WebSocket(url, { headers });
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

test('device ids are unique per account; status endpoint and connect scripts are served', async (t) => {
  process.env.GODCONTROL_DEV_AUTH = 'true';
  process.env.NODE_ENV = 'test';
  const { server } = require('../hub/server');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const wsBase = base.replace('http', 'ws');
  const auth = { Authorization: 'Bearer dev:user-u:devices:connect,devices:read' };
  const sockets = [];
  t.after(async () => { for (const s of sockets) s.terminate(); await new Promise((r) => server.close(r)); });

  const a = await open(wsBase + '/agent/connect?device_id=box&install_id=install-aaaaaaaa', auth); sockets.push(a);
  await new Promise((r) => setTimeout(r, 50));
  let s = await (await fetch(base + '/agent/status?device_id=box&install_id=install-bbbbbbbb', { headers: auth })).json();
  assert.equal(s.online, true);
  assert.equal(s.available, false);
  assert.equal(s.sameInstall, false);
  s = await (await fetch(base + '/agent/status?device_id=box&install_id=install-aaaaaaaa', { headers: auth })).json();
  assert.equal(s.available, true);
  assert.equal(s.sameInstall, true);
  assert.equal((await fetch(base + '/agent/status?device_id=box')).status, 401);
  assert.equal((await fetch(base + '/agent/status?device_id=bad%20id', { headers: auth })).status, 400);

  // A different machine claiming the online id is refused with 4009.
  const b = await open(wsBase + '/agent/connect?device_id=box&install_id=install-bbbbbbbb', auth); sockets.push(b);
  const code = await new Promise((r) => b.once('close', (c) => r(c)));
  assert.equal(code, 4009);
  assert.equal(a.readyState, WebSocket.OPEN, 'original device keeps its connection');

  // The same installation reconnecting supersedes the old socket.
  const a2 = await open(wsBase + '/agent/connect?device_id=box&install_id=install-aaaaaaaa', auth); sockets.push(a2);
  assert.equal(await new Promise((r) => a.once('close', (c) => r(c))), 4001);

  // Another account may use the same id.
  const other = await open(wsBase + '/agent/connect?device_id=box&install_id=install-bbbbbbbb', { Authorization: 'Bearer dev:user-v:devices:connect' }); sockets.push(other);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(other.readyState, WebSocket.OPEN);

  for (const file of ['connect.sh', 'connect.ps1']) {
    const res = await fetch(base + '/' + file);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/plain/);
    const text = await res.text();
    assert.match(text, /enroll\.js/);
    assert.doesNotMatch(text, /password\s*=|PASSWORD=|client_secret|Bearer [A-Za-z0-9]/i, 'no secrets in connect scripts');
  }
});

test('connect.sh is valid bash and setup.js writes private settings with defaults', { skip: process.platform === 'win32' }, () => {
  const syntax = spawnSync('bash', ['-n', path.join(__dirname, '..', 'connect', 'connect.sh')]);
  assert.equal(syntax.status, 0, String(syntax.stderr));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-setup-'));
  try {
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') };
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'autoconnect', 'setup.js'), '--device-id', 'unit-box', '--no-service'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const dir = path.join(home, '.config', 'godcontrol');
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'agent-settings.json'), 'utf8'));
    assert.equal(settings.deviceId, 'unit-box');
    assert.deepEqual(settings.writeRoots, [fs.realpathSync(home)]);
    assert.equal(settings.manageLocalMcp, true);
    assert.equal(settings.allowShell, false);
    assert.match(settings.installId, /^[A-Za-z0-9_-]{8,64}$/);
    assert.equal(fs.statSync(path.join(dir, 'local-mcp-token')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dir, 'agent-settings.json')).mode & 0o777, 0o600);
    assert.ok(fs.readFileSync(path.join(dir, 'local-mcp-token'), 'utf8').trim().length >= 32);
    const consent = JSON.parse(fs.readFileSync(path.join(dir, 'auto-connect.json'), 'utf8'));
    assert.equal(consent.enabled, true);
    // Re-running keeps the install id; renaming needs --force.
    const again = spawnSync(process.execPath, [path.join(__dirname, '..', 'autoconnect', 'setup.js'), '--device-id', 'unit-box', '--no-service', '--allow-shell'], { env, encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
    const s2 = JSON.parse(fs.readFileSync(path.join(dir, 'agent-settings.json'), 'utf8'));
    assert.equal(s2.installId, settings.installId);
    assert.equal(s2.allowShell, true);
    const rename = spawnSync(process.execPath, [path.join(__dirname, '..', 'autoconnect', 'setup.js'), '--device-id', 'other', '--no-service'], { env, encoding: 'utf8' });
    assert.notEqual(rename.status, 0);
    assert.match(rename.stderr, /--force/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
