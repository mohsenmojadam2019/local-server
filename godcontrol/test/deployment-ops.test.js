'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dep = path.join(__dirname, '..', 'deployment');
const hasBash = spawnSync('bash', ['--version']).status === 0;

test('deploy and watchdog scripts parse with bash -n', { skip: !hasBash && 'bash not available' }, () => {
  for (const f of ['deploy.sh', 'godcontrol-watchdog.sh']) {
    const r = spawnSync('bash', ['-n', path.join(dep, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test('restart drop-ins bound crash loops with a start limit and backoff', () => {
  for (const unit of ['godcontrol-auth', 'godcontrol-public']) {
    const conf = fs.readFileSync(path.join(dep, 'systemd', `${unit}.service.d`, '10-restart-limits.conf'), 'utf8');
    assert.match(conf, /^\[Unit\][\s\S]*^StartLimitIntervalSec=\d+/m, unit);
    assert.match(conf, /^StartLimitBurst=\d+$/m, unit);
    assert.match(conf, /^\[Service\][\s\S]*^RestartSec=\S+/m, unit);
    assert.match(conf, /^RestartMaxDelaySec=\S+$/m, unit);
  }
});

test('watchdog timer runs every 5 minutes and checks hub health and auth discovery', () => {
  const timer = fs.readFileSync(path.join(dep, 'systemd', 'godcontrol-watchdog.timer'), 'utf8');
  assert.match(timer, /^OnUnitActiveSec=5min$/m);
  const wd = fs.readFileSync(path.join(dep, 'godcontrol-watchdog.sh'), 'utf8');
  assert.ok(wd.includes('https://mcp.redcoweb.ir/health'));
  assert.ok(wd.includes('/.well-known/openid-configuration'));
});

test('deploy script rolls back on failure', () => {
  const sh = fs.readFileSync(path.join(dep, 'deploy.sh'), 'utf8');
  assert.match(sh, /trap rollback ERR/);
  assert.match(sh, /npm ci --omit=dev/);
});
