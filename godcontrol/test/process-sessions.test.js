'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Policy } = require('../agent/policy');
const { SafeProcessManager, resolveCommand, shellCommand } = require('../agent/process-manager');
const { createOperations } = require('../agent/operations');

function setup(t, extra = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-proc-')));
  const policy = new Policy({ GODCONTROL_WRITE_ROOTS: root, GODCONTROL_ALLOWED_PROGRAMS: 'node', ...extra });
  const processes = new SafeProcessManager({ maxOutputBytes: 65536, timeoutMs: 10000 });
  const ops = createOperations({ policy, processes });
  t.after(() => {
    for (const s of processes.sessions.values()) { try { processes.killTree(s, true); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, policy, processes, ...ops };
}

const REPL = 'process.stdin.setEncoding("utf8");process.stdout.write("ready\\n");process.stdin.on("data",d=>{for(const l of d.split(/\\r?\\n/).filter(Boolean)){if(l==="quit")process.exit(0);process.stdout.write("echo:"+l+"\\n");}});';

test('interactive session: start, interact, read, list, terminate', async (t) => {
  const { processHandlers: h, root } = setup(t);
  const started = await h.start_process({ program: 'node', args: ['-e', REPL], wait_ms: 3000 });
  assert.equal(started.status, 'running');
  assert.match(started.output, /ready/);
  assert.equal(started.cwd, root);
  const reply = await h.interact_with_process({ session_id: started.session_id, input: 'hello', wait_ms: 3000 });
  assert.match(reply.output, /echo:hello/);
  assert.doesNotMatch(reply.output, /ready/); // only new output
  const listed = await h.list_sessions({});
  assert.equal(listed.sessions.length, 1);
  assert.equal(listed.sessions[0].status, 'running');
  const term = await h.force_terminate({ session_id: started.session_id });
  assert.notEqual(term.status, 'running');
  await assert.rejects(h.interact_with_process({ session_id: started.session_id, input: 'x' }), /not running/);
});

test('read_process_output waits for new output and reports exit', async (t) => {
  const { processHandlers: h } = setup(t);
  const s = await h.start_process({ program: 'node', args: ['-e', 'setTimeout(()=>{console.log("late");},300)'], wait_ms: 0, interactive: false });
  const out = await h.read_process_output({ session_id: s.session_id, wait_ms: 3000 });
  assert.match(out.output, /late/);
  await new Promise((r) => setTimeout(r, 200));
  const done = await h.read_process_output({ session_id: s.session_id, wait_ms: 0 });
  assert.equal(done.status, 'exited');
  assert.equal(done.exit_code, 0);
});

test('shell execution is refused unless the policy flag is on', async (t) => {
  const { processHandlers: h } = setup(t);
  await assert.rejects(h.shell_execute({ command: 'echo hi' }), /Shell execution is disabled/);
  await assert.rejects(h.start_process({ command: 'echo hi' }), /Shell execution is disabled/);
});

test('shell_execute runs bash when enabled, stays in approved cwd and hides agent secrets', { skip: process.platform === 'win32' }, async (t) => {
  process.env.GODCONTROL_LOCAL_TOKEN = 'must-not-leak';
  t.after(() => { delete process.env.GODCONTROL_LOCAL_TOKEN; });
  const { processHandlers: h, root } = setup(t, { GODCONTROL_ALLOW_SHELL: 'true' });
  const r = await h.shell_execute({ command: 'pwd; echo "tok=${GODCONTROL_LOCAL_TOKEN:-none}"; exit 3' });
  assert.equal(r.completed, true);
  assert.equal(r.exit_code, 3);
  assert.match(r.output, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(r.output, /tok=none/);
  await assert.rejects(h.shell_execute({ command: 'pwd', cwd: os.homedir() === root ? '/' : os.homedir() }), /outside/);
  const slow = await h.shell_execute({ command: 'sleep 5', wait_ms: 200 });
  assert.equal(slow.completed, false);
  assert.ok(slow.session_id);
  await h.force_terminate({ session_id: slow.session_id });
});

test('kill_process only kills agent-started processes unless allowKillAny', async (t) => {
  const { processHandlers: h } = setup(t);
  const s = await h.start_process({ program: 'node', args: ['-e', 'setInterval(()=>{},1000)'], wait_ms: 0 });
  await assert.rejects(h.kill_process({ pid: process.pid }), /Refusing to kill/);
  await assert.rejects(h.kill_process({ pid: 1 }), /not started by GodControl/);
  const killed = await h.kill_process({ pid: s.pid, force: true });
  assert.equal(killed.killed, true);
  const list = await h.list_processes({ limit: 5000 });
  assert.ok(Array.isArray(list.processes));
  assert.ok(list.total > 0);
});

test('get_device_policy describes roots and switches', async (t) => {
  const { processHandlers: h, root } = setup(t);
  const p = await h.get_device_policy({});
  assert.deepEqual(p.writeRoots, [root]);
  assert.equal(p.allowShell, false);
});

test('Windows command resolution: npm via npm-cli.js, .cmd via cmd.exe with metachar refusal, powershell encoded', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-win-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'npm.cmd'), '');
  fs.writeFileSync(path.join(dir, 'node.exe'), '');
  fs.mkdirSync(path.join(dir, 'node_modules', 'npm', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '');
  fs.writeFileSync(path.join(dir, 'composer.bat'), '');
  fs.writeFileSync(path.join(dir, 'git.exe'), '');
  const env = { PATH: dir, PATHEXT: '.exe;.cmd;.bat', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
  const npm = resolveCommand('npm', ['install'], { platform: 'win32', env });
  assert.equal(npm.file, path.join(dir, 'node.exe'));
  assert.deepEqual(npm.args, [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'install']);
  const composer = resolveCommand('composer', ['install', '--no-dev'], { platform: 'win32', env });
  assert.equal(composer.file, env.ComSpec);
  assert.equal(composer.options.windowsVerbatimArguments, true);
  assert.throws(() => resolveCommand('composer', ['a&calc'], { platform: 'win32', env }), /unsafe/);
  assert.equal(resolveCommand('git', ['status'], { platform: 'win32', env }).file, path.join(dir, 'git.exe'));
  const ps = shellCommand('Get-ChildItem "C:\\x y"', 'powershell', { platform: 'win32', env });
  assert.equal(ps.file, 'powershell.exe');
  assert.equal(Buffer.from(ps.args.at(-1), 'base64').toString('utf16le'), 'Get-ChildItem "C:\\x y"');
  assert.throws(() => shellCommand('ls', 'bash', { platform: 'win32', env }), /Unsupported shell/);
});
