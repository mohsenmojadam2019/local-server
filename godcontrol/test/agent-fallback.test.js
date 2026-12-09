'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');

// An "old" local MCP that only knows the v0.1 tools: v0.4 file tools must fall
// back to the agent's own policy-bounded implementation; legacy tools still go
// to the local MCP.
test('agent falls back to in-agent file ops when the local MCP lacks a v0.4 tool', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-fallback-')));
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const msg = JSON.parse(body || '{}');
      if (msg.method === 'notifications/initialized') { res.statusCode = 204; return res.end(); }
      res.setHeader('content-type', 'application/json');
      if (msg.method === 'initialize') return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
      calls.push(msg.params.name);
      if (msg.params.name === 'ping') return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { online: true, legacy: true } } }));
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'Unknown local tool' }] } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  process.env.GODCONTROL_LOCAL_MCP = 'http://127.0.0.1:' + server.address().port + '/mcp';
  process.env.GODCONTROL_LOCAL_TOKEN = 'x'.repeat(40);
  process.env.GODCONTROL_WRITE_ROOTS = root;
  process.env.GODCONTROL_ALLOWED_PROGRAMS = 'node';
  const { execute } = require('../agent/index');

  const ping = await execute('device_ping', {});
  assert.equal(ping.legacy, true);
  const file = path.join(root, 'f.txt');
  await execute('write_file', { path: file, content: 'a' });
  await execute('write_file', { path: file, content: 'b', mode: 'append' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'ab');
  const read = await execute('read_file', { path: file });
  assert.equal(read.content, 'ab');
  const edited = await execute('edit_block', { path: file, old_string: 'ab', new_string: 'cd' });
  assert.equal(edited.edited, true);
  assert.deepEqual(calls.slice(0, 2), ['ping', 'write_file']);
  await assert.rejects(execute('write_file', { path: path.join(os.tmpdir(), 'nope.txt'), content: 'x' }), /outside the configured policy roots/);
  // Process tools always run inside the agent, never the local MCP.
  const sessions = await execute('list_sessions', {});
  assert.deepEqual(sessions.sessions, []);
  assert.ok(!calls.includes('list_sessions'));
  await assert.rejects(execute('shell_execute', { command: 'echo hi' }), /Shell execution is disabled/);
  await assert.rejects(execute('no_such_tool', {}), /not available on this agent/);
});
