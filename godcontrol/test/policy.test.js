'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startsWithin, Policy } = require('../agent/policy');

test('startsWithin rejects traversal siblings', () => {
  assert.equal(startsWithin('/tmp/root/a.txt', '/tmp/root'), true);
  assert.equal(startsWithin('/tmp/root2/a.txt', '/tmp/root'), false);
});

test('program allowlist accepts only configured bare executable names', () => {
  const p = new Policy({ GODCONTROL_ALLOWED_PROGRAMS: 'git,node', GODCONTROL_READ_ROOTS: '/tmp', GODCONTROL_WRITE_ROOTS: '/tmp' });
  assert.equal(p.assertProgram('git'), true);
  assert.throws(() => p.assertProgram('bash'), /not allowed/);
  assert.throws(() => p.assertProgram('/usr/bin/git'), /not allowed/);
  assert.throws(() => p.assertProgram('git/../sh'), /bare executable/);
  assert.throws(() => p.assertProgram('git;rm'), /bare executable/);
});

test('absolute program paths must match the allowlist exactly and never be shells', () => {
  const p = new Policy({ GODCONTROL_ALLOWED_PROGRAMS: 'git,/opt/xampp/php/php,/bin/bash', GODCONTROL_READ_ROOTS: '/tmp' });
  assert.equal(p.assertProgram('/opt/xampp/php/php'), true);
  assert.throws(() => p.assertProgram('/opt/xampp/php/php2'), /not allowed/);
  assert.throws(() => p.assertProgram('/bin/bash'), /not allowed/);
  assert.throws(() => p.assertProgram('/opt/x"&calc'), /bare executable/);
});

test('shell and kill-any flags default off', () => {
  const p = new Policy({ GODCONTROL_READ_ROOTS: '/tmp' });
  assert.equal(p.allowShell, false);
  assert.equal(p.allowKillAny, false);
  assert.throws(() => p.assertShell(), /Shell execution is disabled/);
  const q = new Policy({ GODCONTROL_READ_ROOTS: '/tmp', GODCONTROL_ALLOW_SHELL: 'true' });
  assert.equal(q.assertShell(), true);
});
