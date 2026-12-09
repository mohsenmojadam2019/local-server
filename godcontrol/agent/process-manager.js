'use strict';

/**
 * Policy-bounded process sessions (Desktop Commander style): start, read
 * incremental output, write to stdin, terminate, list. Programs never run
 * through a shell unless the device policy explicitly enables shell
 * execution (GODCONTROL_ALLOW_SHELL=true). Child processes receive a minimal
 * environment and never see GODCONTROL_* secrets.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const isWindows = process.platform === 'win32';
const POSIX_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'USER', 'TMPDIR'];
const WINDOWS_ENV = [
  'PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
  'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PSModulePath', 'LANG', 'TERM',
];
const CMD_META = /[&|<>^%!"\r\n]/;
const MAX_WAIT_MS = 20000; // stays below the hub's 30 s device-call timeout

function clampInt(value, def, min, max) {
  const n = Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : def;
  return Math.min(Math.max(n, min), max);
}

function quoteCmdArg(arg) {
  return arg === '' || /\s/.test(arg) ? '"' + arg + '"' : arg;
}

function findOnPath(program, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = path.extname(program)
    ? ['']
    : String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir.replace(/^"|"$/g, ''), program + ext);
      try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
    }
  }
  return null;
}

/**
 * Turn an allowlisted program + args into a concrete spawn() call. On Windows
 * npm/npx shims run via node + npm-cli.js, .cmd/.bat shims run via cmd.exe
 * only when no argument contains cmd metacharacters.
 */
function resolveCommand(program, args, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return { file: program, args, options: {} };
  const file = path.isAbsolute(program) ? program : findOnPath(program, env);
  if (!file) return { file: program, args, options: {} };
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file, ext).toLowerCase();
  if ((base === 'npm' || base === 'npx') && (ext === '.cmd' || ext === '.bat' || ext === '')) {
    const dir = path.dirname(file);
    const cli = path.join(dir, 'node_modules', 'npm', 'bin', base + '-cli.js');
    if (fs.existsSync(cli)) {
      const nodeExe = fs.existsSync(path.join(dir, 'node.exe')) ? path.join(dir, 'node.exe') : process.execPath;
      return { file: nodeExe, args: [cli, ...args], options: {} };
    }
  }
  if (ext === '.cmd' || ext === '.bat') {
    if ([file, ...args].some((a) => CMD_META.test(a))) {
      throw new Error('Arguments contain characters that are unsafe for a .cmd/.bat program');
    }
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    const line = [file, ...args].map(quoteCmdArg).join(' ');
    return { file: comspec, args: ['/d', '/s', '/c', '"' + line + '"'], options: { windowsVerbatimArguments: true } };
  }
  if (ext === '.ps1') throw new Error('PowerShell scripts require shell execution');
  return { file, args, options: {} };
}

function shellCommand(command, shell, { platform = process.platform, env = process.env } = {}) {
  const kind = shell || (platform === 'win32' ? 'powershell' : 'bash');
  if (platform === 'win32') {
    if (kind === 'powershell' || kind === 'pwsh') {
      const encoded = Buffer.from(command, 'utf16le').toString('base64');
      return { file: kind === 'pwsh' ? 'pwsh.exe' : 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], options: {}, shell: kind };
    }
    if (kind === 'cmd') {
      return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', '"' + command + '"'], options: { windowsVerbatimArguments: true }, shell: kind };
    }
    throw new Error('Unsupported shell for this device');
  }
  if (kind === 'bash' || kind === 'sh') return { file: kind === 'sh' ? '/bin/sh' : 'bash', args: ['-c', command], options: {}, shell: kind };
  throw new Error('Unsupported shell for this device');
}

class SafeProcessManager {
  constructor({ maxOutputBytes = 1_000_000, timeoutMs = 120_000, maxTimeoutMs = 3_600_000, maxSessions = 20, envAllowlist } = {}) {
    this.maxOutputBytes = maxOutputBytes;
    this.timeoutMs = timeoutMs;
    this.maxTimeoutMs = maxTimeoutMs;
    this.maxSessions = maxSessions;
    this.envAllowlist = envAllowlist || (isWindows ? WINDOWS_ENV : POSIX_ENV);
    this.sessions = new Map();
  }

  childEnv() {
    const env = {};
    for (const key of this.envAllowlist) {
      if (/^GODCONTROL_/i.test(key)) continue;
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    return env;
  }

  prune() {
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [id, s] of this.sessions) {
      if (s.status !== 'running' && (s.endedAt || 0) < cutoff) this.sessions.delete(id);
    }
    const running = [...this.sessions.values()].filter((s) => s.status === 'running').length;
    if (running >= this.maxSessions) throw new Error('Too many running process sessions');
  }

  spawnSession({ file, args, options, label, cwd, timeoutMs, kind, interactive = true }) {
    this.prune();
    const env = this.childEnv();
    const child = spawn(file, args, {
      cwd,
      shell: false,
      stdio: [interactive ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true,
      detached: !isWindows, // own process group so terminate() reaches grandchildren
      ...options,
    });
    const sessionId = crypto.randomUUID();
    const session = {
      id: sessionId,
      pid: child.pid,
      kind,
      program: label.program,
      args: label.args,
      command: label.command,
      cwd,
      startedAt: Date.now(),
      endedAt: null,
      status: 'running',
      exitCode: null,
      signal: null,
      output: '',
      base: 0, // characters dropped from the front of the buffer
      readCursor: 0,
      interactive,
      child,
      waiters: new Set(),
    };
    this.sessions.set(sessionId, session);
    const notify = () => { for (const w of session.waiters) w(); session.waiters.clear(); };
    const append = (chunk) => {
      session.output += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (session.output.length > this.maxOutputBytes) {
        const drop = session.output.length - this.maxOutputBytes;
        session.output = session.output.slice(drop);
        session.base += drop;
      }
      notify();
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    if (child.stdin) child.stdin.on('error', () => {});
    child.on('error', (error) => {
      append('\n[process error] ' + error.message + '\n');
      session.status = 'error';
      session.endedAt = Date.now();
      clearTimeout(session.timer);
      notify();
    });
    child.on('exit', (code, signal) => {
      if (session.status === 'running') session.status = 'exited';
      session.exitCode = code;
      session.signal = signal;
      session.endedAt = Date.now();
      clearTimeout(session.timer);
      notify();
    });
    const limit = clampInt(timeoutMs, this.timeoutMs, 1000, this.maxTimeoutMs);
    session.timer = setTimeout(() => {
      if (session.status === 'running') {
        session.status = 'timed_out';
        this.killTree(session, true);
      }
    }, limit);
    session.timer.unref();
    return session;
  }

  start({ program, args = [], cwd, policy, timeout_ms, interactive = false }) {
    policy.assertProgram(program);
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new Error('args must be an array of strings');
    const resolved = resolveCommand(program, args);
    const session = this.spawnSession({ ...resolved, label: { program, args }, cwd, timeoutMs: timeout_ms, kind: 'program', interactive: !!interactive });
    return this.summary(session);
  }

  startShell({ command, shell, cwd, policy, timeout_ms, interactive = true }) {
    policy.assertShell();
    if (typeof command !== 'string' || !command.trim() || command.length > 32000) throw new Error('Invalid shell command');
    const resolved = shellCommand(command, shell);
    const session = this.spawnSession({ ...resolved, label: { command, program: resolved.shell }, cwd, timeoutMs: timeout_ms, kind: 'shell', interactive: !!interactive });
    return this.summary(session);
  }

  get(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('Unknown process session');
    return session;
  }

  summary(session) {
    return {
      session_id: session.id,
      pid: session.pid,
      kind: session.kind,
      status: session.status,
      program: session.program,
      ...(session.kind === 'program' ? { args: session.args } : { command: String(session.command || '').slice(0, 500) }),
      cwd: session.cwd,
      interactive: session.interactive,
      started_at: new Date(session.startedAt).toISOString(),
      exit_code: session.exitCode,
      signal: session.signal,
    };
  }

  /** Synchronous read (legacy process_read semantics: tail by default). */
  read({ session_id, offset = 0, length = 100000, tail = true, new_only = false }) {
    const session = this.get(session_id);
    const end = session.base + session.output.length;
    const maxLength = Math.max(1, Math.min(Number(length) || 100000, this.maxOutputBytes));
    let start;
    if (new_only) start = Math.max(session.readCursor, session.base);
    else if (tail) start = Math.max(session.base, end - maxLength);
    else start = Math.max(session.base, Number(offset) || 0);
    const output = session.output.slice(start - session.base, start - session.base + maxLength);
    const next = start + output.length;
    if (next > session.readCursor) session.readCursor = next;
    return {
      session_id,
      pid: session.pid,
      status: session.status,
      exit_code: session.exitCode,
      signal: session.signal,
      offset: start,
      next_offset: next,
      dropped_chars: session.base,
      output,
    };
  }

  /** Wait up to wait_ms for new output or exit, then read. */
  async readWait(options) {
    const session = this.get(options.session_id);
    const waitMs = clampInt(options.wait_ms, 0, 0, MAX_WAIT_MS);
    const cursor = options.new_only ? session.readCursor : -1;
    const hasNew = () => session.base + session.output.length > Math.max(cursor, 0);
    if (waitMs > 0 && session.status === 'running' && !(options.new_only && hasNew())) {
      await new Promise((resolve) => {
        const timer = setTimeout(done, waitMs);
        timer.unref();
        function done() { clearTimeout(timer); session.waiters.delete(done); resolve(); }
        session.waiters.add(done);
      });
      // Let a burst of output settle briefly.
      if (session.status === 'running') await new Promise((r) => setTimeout(r, 100));
    }
    return this.read(options);
  }

  async write({ session_id, input, newline = true, wait_ms = 1000 }) {
    const session = this.get(session_id);
    if (session.status !== 'running') throw new Error('Process session is not running');
    if (!session.child.stdin) throw new Error('Process session was started without interactive stdin');
    if (typeof input !== 'string' || input.length > 100000) throw new Error('Invalid process input');
    await new Promise((resolve, reject) => {
      session.child.stdin.write(input + (newline ? (isWindows ? '\r\n' : '\n') : ''), (err) => (err ? reject(err) : resolve()));
    });
    return this.readWait({ session_id, wait_ms, new_only: true, length: this.maxOutputBytes });
  }

  closeStdin({ session_id }) {
    const session = this.get(session_id);
    if (session.child.stdin) session.child.stdin.end();
    return this.summary(session);
  }

  killTree(session, force) {
    const pid = session.pid;
    if (!pid) return;
    if (isWindows) {
      execFile('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true }, () => {});
      if (force) setTimeout(() => { try { session.child.kill(); } catch {} }, 1500).unref();
      return;
    }
    try { process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM'); }
    catch { try { session.child.kill(force ? 'SIGKILL' : 'SIGTERM'); } catch {} }
    if (!force) {
      setTimeout(() => {
        if (session.status === 'running' || session.endedAt === null) {
          try { process.kill(-pid, 'SIGKILL'); } catch {}
        }
      }, 1500).unref();
    }
  }

  async terminate({ session_id }) {
    const session = this.get(session_id);
    if (session.status === 'running') {
      session.status = 'terminated';
      this.killTree(session, false);
      await new Promise((resolve) => {
        if (session.endedAt) return resolve();
        const timer = setTimeout(resolve, 3000);
        timer.unref();
        session.child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    return this.summary(session);
  }

  list() {
    this.prune();
    return { sessions: [...this.sessions.values()].map((s) => ({ ...this.summary(s), runtime_ms: (s.endedAt || Date.now()) - s.startedAt })) };
  }

  ownsPid(pid) {
    return [...this.sessions.values()].some((s) => s.pid === pid && s.status === 'running');
  }

  async listProcesses({ filter, limit = 200 } = {}) {
    const max = clampInt(limit, 200, 1, 2000);
    const needle = filter ? String(filter).toLowerCase() : '';
    const rows = await new Promise((resolve, reject) => {
      if (isWindows) {
        execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8_000_000, timeout: 15000 }, (err, stdout) => {
          if (err) return reject(new Error('Could not list processes'));
          resolve(stdout.split(/\r?\n/).filter(Boolean).map((line) => {
            const cols = line.match(/"([^"]*)"/g)?.map((c) => c.slice(1, -1)) || [];
            return { pid: Number(cols[1]), name: cols[0], session: cols[2], memory: cols[4] };
          }));
        });
      } else {
        execFile('ps', ['-eo', 'pid=,ppid=,user=,pcpu=,pmem=,comm='], { maxBuffer: 8_000_000, timeout: 15000 }, (err, stdout) => {
          if (err) return reject(new Error('Could not list processes'));
          resolve(stdout.split('\n').filter(Boolean).map((line) => {
            const m = line.trim().split(/\s+/);
            return { pid: Number(m[0]), ppid: Number(m[1]), user: m[2], cpu: Number(m[3]), mem: Number(m[4]), name: m.slice(5).join(' ') };
          }));
        });
      }
    });
    const filtered = rows.filter((r) => Number.isInteger(r.pid) && (!needle || String(r.name).toLowerCase().includes(needle)));
    return {
      processes: filtered.slice(0, max).map((r) => ({ ...r, started_by_agent: this.ownsPid(r.pid) })),
      total: filtered.length,
      truncated: filtered.length > max,
    };
  }

  async killProcess({ pid, force = false, policy }) {
    const target = Number(pid);
    if (!Number.isInteger(target) || target <= 0) throw new Error('Invalid pid');
    if (target === process.pid || target === process.ppid) throw new Error('Refusing to kill the GodControl agent');
    const owned = [...this.sessions.values()].find((s) => s.pid === target && s.status === 'running');
    if (owned) {
      owned.status = 'terminated';
      this.killTree(owned, !!force);
      return { pid: target, killed: true, session_id: owned.id };
    }
    if (!policy?.allowKillAny) throw new Error('Process was not started by GodControl and device policy forbids killing it');
    if (isWindows) {
      await new Promise((resolve, reject) => execFile('taskkill', ['/PID', String(target), '/T', ...(force ? ['/F'] : [])], { windowsHide: true }, (err) => (err ? reject(new Error('Could not kill process')) : resolve())));
    } else {
      try { process.kill(target, force ? 'SIGKILL' : 'SIGTERM'); }
      catch { throw new Error('Could not kill process'); }
    }
    return { pid: target, killed: true };
  }
}

module.exports = { SafeProcessManager, resolveCommand, shellCommand, findOnPath, MAX_WAIT_MS };
