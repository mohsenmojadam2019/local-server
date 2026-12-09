'use strict';

/**
 * Policy-bounded filesystem operations shared by the Windows loopback MCP and
 * the agent (Linux devices whose local MCP lacks a tool fall back to these).
 * Every path goes through policy.assertPath; write operations require a
 * writable root. Sizes and result counts are capped.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_WRITE_BYTES = 1_000_000;
const DEFAULT_READ_LINES = 1000;
const MAX_READ_LINES = 20000;
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', '.svn', '.hg', '__pycache__', '.next']);

function clampInt(value, def, min, max) {
  const n = Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : def;
  return Math.min(Math.max(n, min), max);
}

async function readFile(policy, a) {
  const p = await policy.assertPath(a.path);
  const stat = await fs.stat(p);
  if (!stat.isFile()) throw new Error('Path is not a regular file');
  const maxBytes = Math.min(policy.maxFileBytes, 2_000_000);
  if (stat.size > maxBytes * 4) throw new Error('File exceeds device read limit; use offset/length on a smaller file or fs_read with maxBytes');
  const raw = await fs.readFile(p);
  const text = raw.toString('utf8');
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  const length = clampInt(a.length, DEFAULT_READ_LINES, 1, MAX_READ_LINES);
  let offset = clampInt(a.offset, 0, -totalLines, totalLines);
  // Negative offset = tail (last N lines), like Desktop Commander.
  let start = offset < 0 ? Math.max(0, totalLines + offset) : offset;
  let selected = lines.slice(start, start + (offset < 0 ? -offset : length));
  let content = selected.join('\n');
  let truncated = false;
  if (Buffer.byteLength(content) > maxBytes) {
    content = Buffer.from(content).subarray(0, maxBytes).toString('utf8');
    truncated = true;
  }
  return {
    path: p,
    content,
    offset: start,
    lines_returned: selected.length,
    total_lines: totalLines,
    size: stat.size,
    truncated,
    has_more: start + selected.length < totalLines,
  };
}

async function readMultipleFiles(policy, a) {
  const paths = Array.isArray(a.paths) ? a.paths.slice(0, 50) : [];
  if (!paths.length) throw new Error('paths must be a non-empty array');
  const files = [];
  for (const item of paths) {
    try {
      const r = await readFile(policy, { path: item, offset: 0, length: clampInt(a.length, DEFAULT_READ_LINES, 1, MAX_READ_LINES) });
      files.push(r);
    } catch (error) {
      files.push({ path: String(item), error: error.message });
    }
  }
  return { files };
}

async function writeFile(policy, a) {
  const p = await policy.assertPath(a.path, true);
  if (typeof a.content !== 'string' || Buffer.byteLength(a.content) > MAX_WRITE_BYTES) throw new Error('Invalid file content');
  const mode = a.mode === 'append' ? 'append' : 'rewrite';
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, a.content, { encoding: 'utf8', flag: mode === 'append' ? 'a' : 'w' });
  const stat = await fs.stat(p);
  return { path: p, written: true, mode, size: stat.size };
}

async function createDirectory(policy, a) {
  const p = await policy.assertPath(a.path, true);
  await fs.mkdir(p, { recursive: true });
  return { path: p, created: true };
}

async function moveFile(policy, a) {
  const source = await policy.assertPath(a.source, true);
  const destination = await policy.assertPath(a.destination, true);
  await fs.lstat(source);
  try {
    await fs.lstat(destination);
    if (!a.overwrite) throw new Error('Destination already exists');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await fs.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.cp(source, destination, { recursive: true, force: !!a.overwrite, errorOnExist: !a.overwrite });
    await fs.rm(source, { recursive: true });
  }
  return { source, destination, moved: true };
}

async function editBlock(policy, a) {
  const p = await policy.assertPath(a.path, true);
  if (!a.old_text || typeof a.new_text !== 'string') throw new Error('Invalid edit');
  const old = await fs.readFile(p, 'utf8');
  const expected = clampInt(a.expected_replacements, 1, 1, 10000);
  let count = 0;
  for (let i = old.indexOf(a.old_text); i !== -1; i = old.indexOf(a.old_text, i + a.old_text.length)) count += 1;
  if (count === 0) throw new Error('old_text not found');
  if (count !== expected) {
    throw new Error(expected === 1 ? 'old_text must be unique' : 'old_text occurrence count does not match expected_replacements');
  }
  await fs.writeFile(p, old.split(a.old_text).join(a.new_text), 'utf8');
  return { path: p, edited: true, replacements: count };
}

function globToRegExp(glob) {
  const escaped = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/\\\\]*').replace(/\?/g, '.').replace(/\u0000/g, '.*');
  return new RegExp('^' + escaped + '$', 'i');
}

function buildMatcher(pattern, { regex, caseSensitive }) {
  const source = String(pattern || '');
  if (!source) throw new Error('Search pattern must not be empty');
  if (regex) {
    if (source.length > 1000) throw new Error('Regex pattern too long');
    let re;
    try { re = new RegExp(source, caseSensitive ? '' : 'i'); }
    catch { throw new Error('Invalid regular expression'); }
    return (text) => {
      const m = re.exec(text);
      return m ? m.index : -1;
    };
  }
  const needle = caseSensitive ? source : source.toLowerCase();
  return (text) => (caseSensitive ? text : text.toLowerCase()).indexOf(needle);
}

/**
 * Breadth-first search bounded by maxResults, maxFiles (entries visited),
 * maxDepth and per-file size. mode 'files' matches names; 'content' matches
 * lines and returns line numbers with optional context.
 */
async function search(policy, a) {
  const start = await policy.assertPath(a.root);
  const mode = a.mode === 'files' ? 'files' : 'content';
  const limit = clampInt(a.maxResults, 100, 1, 1000);
  const maxVisited = clampInt(a.maxFiles, 5000, 1, 50000);
  const maxDepth = clampInt(a.maxDepth, 8, 0, 32);
  const contextLines = clampInt(a.contextLines, 0, 0, 10);
  const maxFileSize = clampInt(a.maxFileBytes, 512 * 1024, 1024, 5 * 1024 * 1024);
  const includeHidden = !!a.includeHidden;
  const fileRe = a.fileGlob ? globToRegExp(a.fileGlob) : null;
  const match = buildMatcher(a.pattern, { regex: !!a.regex, caseSensitive: !!a.caseSensitive });
  const deadline = Date.now() + clampInt(a.timeoutMs, 15000, 500, 25000);
  const matches = [];
  const pending = [{ dir: start, depth: 0 }];
  let visited = 0;
  let timedOut = false;
  while (pending.length && matches.length < limit && visited < maxVisited) {
    if (Date.now() > deadline) { timedOut = true; break; }
    const current = pending.shift();
    let entries;
    try { entries = await fs.readdir(current.dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (++visited > maxVisited || matches.length >= limit) break;
      if (ent.isSymbolicLink()) continue;
      if (!includeHidden && ent.name.startsWith('.')) continue;
      const full = path.join(current.dir, ent.name);
      if (ent.isDirectory()) {
        if (current.depth < maxDepth && (a.includeIgnored || !SKIP_DIRS.has(ent.name))) pending.push({ dir: full, depth: current.depth + 1 });
        if (mode === 'files' && match(ent.name) !== -1) matches.push({ path: full, type: 'directory' });
        continue;
      }
      if (!ent.isFile()) continue;
      if (fileRe && !fileRe.test(ent.name) && !fileRe.test(path.relative(start, full).split(path.sep).join('/'))) continue;
      if (mode === 'files') {
        if (match(ent.name) !== -1) matches.push({ path: full, type: 'file' });
        continue;
      }
      let stat;
      try { stat = await fs.stat(full); } catch { continue; }
      if (stat.size > maxFileSize) continue;
      const buf = await fs.readFile(full).catch(() => null);
      if (!buf || buf.includes(0)) continue; // skip binaries
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < limit; i += 1) {
        const col = match(lines[i]);
        if (col === -1) continue;
        const hit = { path: full, line: i + 1, column: col + 1, text: lines[i].slice(0, 500) };
        if (contextLines) {
          hit.before = lines.slice(Math.max(0, i - contextLines), i).map((l) => l.slice(0, 500));
          hit.after = lines.slice(i + 1, i + 1 + contextLines).map((l) => l.slice(0, 500));
        }
        // Back-compat field used by older clients.
        hit.excerpt = lines[i].slice(0, 240);
        matches.push(hit);
      }
    }
  }
  return {
    root: start,
    mode,
    matches,
    visited,
    limited: matches.length >= limit || visited >= maxVisited || timedOut,
    timed_out: timedOut,
  };
}

const FS_OPERATIONS = {
  read_file: readFile,
  read_multiple_files: readMultipleFiles,
  write_file: writeFile,
  create_directory: createDirectory,
  move_file: moveFile,
  edit_block_v2: editBlock,
  search_v2: search,
};

module.exports = { readFile, readMultipleFiles, writeFile, createDirectory, moveFile, editBlock, search, FS_OPERATIONS, globToRegExp };
