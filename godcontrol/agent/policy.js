'use strict';

const fs = require('fs');
const path = require('path');

function splitList(value) {
  return String(value || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
}

function flag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

function startsWithin(target, root) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * Canonicalise a path that may not exist yet: resolve symlinks on the nearest
 * existing ancestor and re-append the (non-existent, therefore symlink-free)
 * remainder. This lets create_directory/write_file target new nested paths
 * while still detecting symlink escapes.
 */
async function canonicalExistingOrParent(inputPath) {
  const absolute = path.resolve(inputPath);
  try { return await fs.promises.realpath(absolute); }
  catch {
    const rest = [];
    let current = absolute;
    for (let i = 0; i < 64; i += 1) {
      const parent = path.dirname(current);
      rest.unshift(path.basename(current));
      if (parent === current) break;
      try {
        const real = await fs.promises.realpath(parent);
        return path.join(real, ...rest);
      } catch {
        current = parent;
      }
    }
    throw new Error('Path is outside the configured policy roots');
  }
}

const isWindows = process.platform === 'win32';
const SHELL_NAMES = /^(sh|bash|zsh|dash|ksh|fish|csh|tcsh|cmd|cmd\.exe|powershell|powershell\.exe|pwsh|pwsh\.exe|wsl|wsl\.exe)$/i;

function normaliseProgramPath(value) {
  const resolved = path.resolve(value);
  return isWindows ? resolved.toLowerCase() : resolved;
}

class Policy {
  constructor(env = process.env) {
    this.readRoots = splitList(env.GODCONTROL_READ_ROOTS);
    this.writeRoots = splitList(env.GODCONTROL_WRITE_ROOTS);
    const programs = splitList(env.GODCONTROL_ALLOWED_PROGRAMS || env.GODCONTROL_ALLOWED_COMMANDS);
    // Bare names (git, npm) are resolved via PATH; absolute entries
    // (C:\xampp\php\php.exe) are only matched exactly.
    this.programs = new Set(programs.filter((p) => !path.isAbsolute(p)).map((p) => (isWindows ? p.toLowerCase() : p)));
    this.programPaths = new Set(programs.filter((p) => path.isAbsolute(p)).map(normaliseProgramPath));
    this.maxFileBytes = Number(env.GODCONTROL_MAX_FILE_BYTES || 2_000_000);
    this.maxOutputBytes = Number(env.GODCONTROL_MAX_OUTPUT_BYTES || 1_000_000);
    this.allowShell = flag(env.GODCONTROL_ALLOW_SHELL);
    this.allowKillAny = flag(env.GODCONTROL_ALLOW_KILL_ANY);
    this.processTimeoutMs = Number(env.GODCONTROL_PROCESS_TIMEOUT_MS || 120000);
    this.maxSessions = Number(env.GODCONTROL_MAX_SESSIONS || 20);
  }

  async assertPath(inputPath, write = false) {
    if (!inputPath) throw new Error('Path is required');
    const target = await canonicalExistingOrParent(inputPath);
    const roots = write ? this.writeRoots : [...new Set([...this.readRoots, ...this.writeRoots])];
    if (!roots.length) throw new Error('No allowed roots configured');
    for (const rootInput of roots) {
      let root;
      try { root = await fs.promises.realpath(path.resolve(rootInput)); } catch { continue; }
      if (startsWithin(target, root)) return target;
    }
    throw new Error('Path is outside the configured policy roots');
  }

  /** Returns the program as given when allowed. Absolute paths must match an allowlisted path exactly. */
  assertProgram(program) {
    const value = String(program || '').trim();
    if (!value) throw new Error('Program must be a bare executable name');
    if (path.isAbsolute(value)) {
      if (/[\0\r\n"<>|&^%]/.test(value)) throw new Error('Program must be a bare executable name');
      if (SHELL_NAMES.test(path.basename(value))) throw new Error('Program is not allowed by device policy');
      if (!this.programPaths.has(normaliseProgramPath(value))) throw new Error('Program is not allowed by device policy');
      return true;
    }
    if (value.includes('/') || value.includes('\\') || !/^[A-Za-z0-9._+-]+$/.test(value)) {
      throw new Error('Program must be a bare executable name');
    }
    if (!this.programs.has(isWindows ? value.toLowerCase() : value)) throw new Error('Program is not allowed by device policy');
    return true;
  }

  assertShell() {
    if (!this.allowShell) throw new Error('Shell execution is disabled by device policy');
    return true;
  }

  describe() {
    return {
      readRoots: [...new Set([...this.readRoots, ...this.writeRoots])],
      writeRoots: [...this.writeRoots],
      allowedPrograms: [...this.programs, ...this.programPaths],
      allowShell: this.allowShell,
      allowKillAny: this.allowKillAny,
      maxFileBytes: this.maxFileBytes,
      maxOutputBytes: this.maxOutputBytes,
      processTimeoutMs: this.processTimeoutMs,
    };
  }
}

module.exports = { Policy, startsWithin, canonicalExistingOrParent, splitList, flag };
