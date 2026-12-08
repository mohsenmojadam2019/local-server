'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Policy } = require('../agent/policy');
const ops = require('../agent/fs-ops');

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-fsops-'));
  const root = path.join(tmp, 'root');
  const ro = path.join(tmp, 'readonly');
  fs.mkdirSync(root); fs.mkdirSync(ro);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const policy = new Policy({ GODCONTROL_WRITE_ROOTS: root, GODCONTROL_READ_ROOTS: ro });
  return { tmp, root: fs.realpathSync(root), ro: fs.realpathSync(ro), policy };
}

test('read_file supports line offset, length and negative tail offsets', async (t) => {
  const { root, policy } = setup(t);
  const file = path.join(root, 'a.txt');
  fs.writeFileSync(file, Array.from({ length: 10 }, (_, i) => 'line' + (i + 1)).join('\n'));
  const mid = await ops.readFile(policy, { path: file, offset: 2, length: 3 });
  assert.equal(mid.content, 'line3\nline4\nline5');
  assert.equal(mid.total_lines, 10);
  assert.equal(mid.has_more, true);
  const tail = await ops.readFile(policy, { path: file, offset: -2 });
  assert.equal(tail.content, 'line9\nline10');
  assert.equal(tail.has_more, false);
});

test('read_multiple_files reports per-file errors inline', async (t) => {
  const { root, policy, tmp } = setup(t);
  fs.writeFileSync(path.join(root, 'x.txt'), 'x');
  const res = await ops.readMultipleFiles(policy, { paths: [path.join(root, 'x.txt'), path.join(tmp, 'outside.txt')] });
  assert.equal(res.files[0].content, 'x');
  assert.match(res.files[1].error, /outside the configured policy roots/);
});

test('write_file rewrites and appends, create_directory makes nested dirs, writes need write roots', async (t) => {
  const { root, ro, policy } = setup(t);
  const file = path.join(root, 'deep', 'er', 'f.txt');
  await ops.writeFile(policy, { path: file, content: 'a' });
  await ops.writeFile(policy, { path: file, content: 'b', mode: 'append' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'ab');
  await ops.writeFile(policy, { path: file, content: 'c' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'c');
  const dir = await ops.createDirectory(policy, { path: path.join(root, 'n1', 'n2', 'n3') });
  assert.equal(fs.statSync(dir.path).isDirectory(), true);
  await assert.rejects(ops.writeFile(policy, { path: path.join(ro, 'no.txt'), content: 'x' }), /outside the configured policy roots/);
});

test('move_file renames inside write roots and refuses to clobber unless overwrite', async (t) => {
  const { root, ro, policy } = setup(t);
  fs.writeFileSync(path.join(root, 'a.txt'), 'A');
  fs.writeFileSync(path.join(root, 'b.txt'), 'B');
  await assert.rejects(ops.moveFile(policy, { source: path.join(root, 'a.txt'), destination: path.join(root, 'b.txt') }), /Destination already exists/);
  await ops.moveFile(policy, { source: path.join(root, 'a.txt'), destination: path.join(root, 'sub', 'c.txt') });
  assert.equal(fs.readFileSync(path.join(root, 'sub', 'c.txt'), 'utf8'), 'A');
  await assert.rejects(ops.moveFile(policy, { source: path.join(root, 'b.txt'), destination: path.join(ro, 'b.txt') }), /outside/);
});

test('edit_block honours expected_replacements', async (t) => {
  const { root, policy } = setup(t);
  const file = path.join(root, 'e.txt');
  fs.writeFileSync(file, 'foo bar foo');
  await assert.rejects(ops.editBlock(policy, { path: file, old_text: 'foo', new_text: 'x' }), /must be unique/);
  const r = await ops.editBlock(policy, { path: file, old_text: 'foo', new_text: 'x', expected_replacements: 2 });
  assert.equal(r.replacements, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), 'x bar x');
});

test('search supports regex, case sensitivity, context, globs and limits', async (t) => {
  const { root, policy } = setup(t);
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'src', 'a.php'), "<?php\n$x = 1;\nfunction getUser() {}\nfunction GETUSER() {}\n");
  fs.writeFileSync(path.join(root, 'src', 'b.js'), 'function getUser() {}\n');
  fs.writeFileSync(path.join(root, 'node_modules', 'c.js'), 'function getUser() {}\n');
  const re = await ops.search(policy, { root, pattern: 'function\\s+get\\w+', regex: true, caseSensitive: true, fileGlob: '*.php', contextLines: 1 });
  assert.equal(re.matches.length, 1);
  assert.equal(re.matches[0].line, 3);
  assert.deepEqual(re.matches[0].before, ['$x = 1;']);
  const ci = await ops.search(policy, { root, pattern: 'getuser' });
  assert.equal(ci.matches.length, 3); // node_modules skipped
  const ign = await ops.search(policy, { root, pattern: 'getuser', includeIgnored: true });
  assert.equal(ign.matches.length, 4);
  const lim = await ops.search(policy, { root, pattern: 'getuser', maxResults: 1 });
  assert.equal(lim.matches.length, 1);
  assert.equal(lim.limited, true);
  const files = await ops.search(policy, { root, pattern: 'b.js', mode: 'files' });
  assert.equal(files.matches[0].path, path.join(root, 'src', 'b.js'));
  await assert.rejects(ops.search(policy, { root, pattern: '(', regex: true }), /Invalid regular expression/);
});
