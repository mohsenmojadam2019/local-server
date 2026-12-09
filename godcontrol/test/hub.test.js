'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { signDeviceToken } = require('../hub/device-auth');

test('hub routes authenticated MCP calls to an enrolled device', async (t) => {
  process.env.GODCONTROL_DEV_AUTH = 'true';
  process.env.NODE_ENV = 'test';
  process.env.GODCONTROL_DEVICE_HMAC_SECRET = 'integration-secret';

  const { server } = require('../hub/server');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const port = server.address().port;
  const token = signDeviceToken({
    userId: 'user-1',
    deviceId: 'device-1',
    name: 'fixture-device',
    exp: Math.floor(Date.now() / 1000) + 60,
  }, process.env.GODCONTROL_DEVICE_HMAC_SECRET);

  const ws = new WebSocket('ws://127.0.0.1:' + port + '/agent/connect', {
    headers: { Authorization: 'Device ' + token },
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  t.after(async () => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      await new Promise((resolve) => {
        ws.once('close', resolve);
        ws.close();
        setTimeout(resolve, 500).unref();
      });
    }
    await new Promise((resolve) => server.close(resolve));
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type !== 'call') return;
    ws.send(JSON.stringify({ type: 'ack', callId: msg.callId }));
    // Simulate an ordinary agent refusal without weakening device policy.
    const error = msg.tool === 'shell_execute'
      ? 'Tool is not available on this agent'
      : msg.tool === 'process_start' && msg.args.program === 'ls'
      ? 'Program is not allowed by device policy'
      : msg.tool === 'fs_read' && msg.args.maxBytes === 128
        ? 'File exceeds maxBytes limit' : null;
    ws.send(JSON.stringify({
      type: 'result',
      callId: msg.callId,
      ok: !error,
      ...(error ? { error } : { result: { echoedTool: msg.tool, args: msg.args } }),
    }));
  });

  const auth = 'Bearer dev:user-1:profile:read,devices:read,files:read,files:write,git:read,process:run,system:read';
  const post = async (body, withAuth = true) => {
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (withAuth) headers.authorization = auth;
    return fetch('http://127.0.0.1:' + port + '/mcp', {
      method: 'POST', headers, body: JSON.stringify(body),
    });
  };

  const initRes = await post({
    jsonrpc: '2.0', id: 0, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  }, false);
  const initJson = await initRes.json();
  assert.match(initJson.result.instructions, /read-only tools/i);

  const listRes = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, false);
  const listJson = await listRes.json();
  assert.equal(listJson.result.tools.length, 30);

  const devicesRes = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'devices_list', arguments: {} } });
  const devicesJson = await devicesRes.json();
  assert.equal(devicesJson.result.structuredContent.devices[0].deviceId, 'device-1');

  const pingRes = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'device_ping', arguments: { deviceId: 'device-1' } } });
  const pingJson = await pingRes.json();
  assert.equal(pingJson.result.structuredContent.echoedTool, 'device_ping');

  const deniedExec = await post({ jsonrpc: '2.0', id: 30, method: 'tools/call', params: {
    name: 'process_start', arguments: { deviceId: 'device-1', program: 'ls', cwd: '/allowed/project' },
  } });
  assert.equal(deniedExec.status, 400);
  const deniedExecJson = await deniedExec.json();
  assert.equal(deniedExecJson.error.code, -32013);
  assert.match(deniedExecJson.error.message, /allowlist/i);
  assert.doesNotMatch(deniedExecJson.error.message, /\/allowed\//);

  const smallRead = await post({ jsonrpc: '2.0', id: 31, method: 'tools/call', params: {
    name: 'fs_read', arguments: { deviceId: 'device-1', path: '/allowed/README.md', maxBytes: 128 },
  } });
  assert.equal(smallRead.status, 400);
  const smallReadJson = await smallRead.json();
  assert.equal(smallReadJson.error.code, -32014);
  assert.match(smallReadJson.error.message, /get_file_info/);

  // An already-enrolled older agent answers v0.4 tools with a refusal: the hub
  // turns it into an actionable update hint instead of an internal error.
  const oldAgent = await post({ jsonrpc: '2.0', id: 32, method: 'tools/call', params: {
    name: 'shell_execute', arguments: { deviceId: 'device-1', command: 'echo hi' },
  } });
  assert.equal(oldAgent.status, 400);
  assert.equal((await oldAgent.json()).error.code, -32016);

  const newTool = await post({ jsonrpc: '2.0', id: 33, method: 'tools/call', params: {
    name: 'read_file', arguments: { deviceId: 'device-1', path: '/allowed/a.txt', offset: 5, length: 10 },
  } });
  const newToolJson = await newTool.json();
  assert.equal(newToolJson.result.structuredContent.echoedTool, 'read_file');
  assert.deepEqual(newToolJson.result.structuredContent.args, { path: '/allowed/a.txt', offset: 5, length: 10 });

  const health = await (await fetch('http://127.0.0.1:' + port + '/health')).json();
  assert.equal(health.version, require('../package.json').version);

  const unauthRes = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'devices_list', arguments: {} } }, false);
  assert.equal(unauthRes.status, 401);
  assert.match(unauthRes.headers.get('www-authenticate') || '', /oauth-protected-resource/);
  const unauthJson = await unauthRes.json();
  assert.ok(unauthJson.error.data._meta['mcp/www_authenticate']);

  const malformed = await fetch('http://127.0.0.1:' + port + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad json',
  });
  assert.equal(malformed.status, 400);
  const malformedJson = await malformed.json();
  assert.equal(malformedJson.error.code, -32700);

  const robots = await fetch('http://127.0.0.1:' + port + '/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Disallow: \/$/m);

  const metadata = await fetch('http://127.0.0.1:' + port + '/.well-known/oauth-protected-resource/mcp');
  assert.equal(metadata.status, 200);
  assert.deepEqual((await metadata.json()).authorization_servers, []);

  const getMcp = await fetch('http://127.0.0.1:' + port + '/mcp');
  assert.equal(getMcp.status, 401);
  assert.match(getMcp.headers.get('www-authenticate') || '', /oauth-protected-resource/);
});
