#!/usr/bin/env node
'use strict';

/**
 * Per-user GodControl device setup for Linux and macOS (Windows uses
 * install-windows.ps1). Writes agent settings, a random local MCP token
 * (0600), the local consent switch, and installs autostart:
 *   Linux: systemd --user unit (falls back to a crontab @reboot entry)
 *   macOS: launchd LaunchAgent
 *
 *   node autoconnect/setup.js --device-id ID [--name NAME] [--root DIR]... [--read-root DIR]...
 *        [--allow-shell | --no-shell] [--program NAME]... [--no-service] [--force] [--disable]
 * Never stores account passwords. The OAuth device credential is created by agent/enroll.js.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { configPaths, readJson, validateSettings } = require('./config');

const BASE = path.resolve(__dirname, '..');
const SERVICE = 'godcontrol-autoconnect.service';
const LAUNCHD_LABEL = 'ir.redcoweb.godcontrol.autoconnect';

function parseArgs(argv) {
  const out = { roots: [], readRoots: [], programs: [], allowShell: false, service: true, force: false, disable: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v === undefined) throw new Error(a + ' needs a value'); return v; };
    if (a === '--device-id') out.deviceId = next();
    else if (a === '--name') out.name = next();
    else if (a === '--root') out.roots.push(next());
    else if (a === '--read-root') out.readRoots.push(next());
    else if (a === '--program') out.programs.push(next());
    else if (a === '--allow-shell') out.allowShell = true;
    else if (a === '--no-shell') out.noShell = true;
    else if (a === '--no-service') out.service = false;
    else if (a === '--force') out.force = true;
    else if (a === '--disable') out.disable = true;
    else throw new Error('Unknown option ' + a);
  }
  return out;
}

function defaultDeviceId() {
  return os.hostname().split('.')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'device';
}

function resolveRoots(list) {
  const out = [];
  for (const candidate of list) {
    if (!candidate) continue;
    if (/[,;]/.test(candidate)) throw new Error('Root paths must not contain "," or ";": ' + candidate);
    const full = path.resolve(candidate.replace(/^~(?=$|\/)/, os.homedir()));
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) { console.warn('Skipping missing root: ' + full); continue; }
    const real = fs.realpathSync(full);
    if (!out.includes(real)) out.push(real);
  }
  return out;
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', stdio: opts.stdio || 'pipe', ...opts });
}

function writeSecureJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function installSystemd(nodeBin) {
  const unitDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  const unit = `[Unit]
Description=GodControl device agent (owner-controlled, consent-gated)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${BASE}
EnvironmentFile=-%h/.config/godcontrol/agent.env
ExecStart=${nodeBin} ${path.join(BASE, 'autoconnect', 'launcher.js')}
Restart=always
RestartSec=15
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=default.target
`;
  fs.writeFileSync(path.join(unitDir, SERVICE), unit, { mode: 0o644 });
  const reload = run('systemctl', ['--user', 'daemon-reload']);
  if (reload.status !== 0) return false;
  run('systemctl', ['--user', 'enable', SERVICE]);
  const restart = run('systemctl', ['--user', 'restart', SERVICE]);
  if (restart.status !== 0) return false;
  const linger = run('loginctl', ['enable-linger', os.userInfo().username]);
  if (linger.status !== 0) console.warn('Note: run "sudo loginctl enable-linger ' + os.userInfo().username + '" so the agent starts at boot without a login session.');
  console.log('Autostart: systemd --user service ' + SERVICE);
  console.log('Status:    systemctl --user status ' + SERVICE + '   Logs: journalctl --user -u ' + SERVICE + ' -f');
  return true;
}

function installCron(nodeBin) {
  const logDir = path.join(os.homedir(), '.local', 'state', 'godcontrol');
  fs.mkdirSync(logDir, { recursive: true });
  const launcher = path.join(BASE, 'autoconnect', 'launcher.js');
  const line = `@reboot cd ${JSON.stringify(BASE)} && ${JSON.stringify(nodeBin)} ${JSON.stringify(path.join(BASE, 'autoconnect', 'supervise.js'))} >> ${JSON.stringify(path.join(logDir, 'agent.log'))} 2>&1 # godcontrol-autoconnect`;
  const current = run('crontab', ['-l']);
  if (current.error) return false;
  const kept = (current.status === 0 ? current.stdout : '').split('\n').filter((l) => l && !l.includes('# godcontrol-autoconnect'));
  const write = run('crontab', ['-'], { input: [...kept, line].join('\n') + '\n' });
  if (write.status !== 0) return false;
  run('pkill', ['-f', launcher]);
  const child = require('node:child_process').spawn(nodeBin, [path.join(BASE, 'autoconnect', 'supervise.js')], {
    cwd: BASE, detached: true, stdio: ['ignore', fs.openSync(path.join(logDir, 'agent.log'), 'a'), fs.openSync(path.join(logDir, 'agent.log'), 'a')],
  });
  child.unref();
  console.log('Autostart: crontab @reboot (systemd --user unavailable). Log: ' + path.join(logDir, 'agent.log'));
  return true;
}

function installLaunchd(nodeBin) {
  const agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  const logDir = path.join(os.homedir(), 'Library', 'Logs', 'GodControl');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  const plistPath = path.join(agentsDir, LAUNCHD_LABEL + '.plist');
  const x = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key><array><string>${x(nodeBin)}</string><string>${x(path.join(BASE, 'autoconnect', 'launcher.js'))}</string></array>
  <key>WorkingDirectory</key><string>${x(BASE)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${x(path.dirname(nodeBin))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StandardOutPath</key><string>${x(path.join(logDir, 'agent.log'))}</string>
  <key>StandardErrorPath</key><string>${x(path.join(logDir, 'agent.log'))}</string>
</dict></plist>
`;
  fs.writeFileSync(plistPath, plist, { mode: 0o644 });
  const uid = String(process.getuid());
  run('launchctl', ['bootout', 'gui/' + uid, plistPath]);
  let r = run('launchctl', ['bootstrap', 'gui/' + uid, plistPath]);
  if (r.status !== 0) { run('launchctl', ['unload', plistPath]); r = run('launchctl', ['load', '-w', plistPath]); }
  if (r.status !== 0) { console.error('launchctl failed: ' + (r.stderr || '').trim()); return false; }
  run('launchctl', ['kickstart', '-k', 'gui/' + uid + '/' + LAUNCHD_LABEL]);
  console.log('Autostart: launchd agent ' + LAUNCHD_LABEL + '. Log: ' + path.join(logDir, 'agent.log'));
  return true;
}

function disable(paths) {
  const consent = readJson(paths.consent);
  if (consent) writeSecureJson(paths.consent, { ...consent, enabled: false });
  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', LAUNCHD_LABEL + '.plist');
    run('launchctl', ['bootout', 'gui/' + process.getuid(), plistPath]);
  } else {
    run('systemctl', ['--user', 'disable', '--now', SERVICE]);
    const current = run('crontab', ['-l']);
    if (current.status === 0 && current.stdout.includes('# godcontrol-autoconnect')) {
      run('crontab', ['-'], { input: current.stdout.split('\n').filter((l) => !l.includes('# godcontrol-autoconnect')).join('\n') });
    }
    run('pkill', ['-f', path.join(BASE, 'autoconnect')]);
  }
  console.log('GodControl auto-connect disabled. Re-run the connect command to enable it again.');
}

function main() {
  if (process.platform === 'win32') throw new Error('On Windows use autoconnect\\install-windows.ps1 (connect.ps1 does this for you)');
  const opts = parseArgs(process.argv.slice(2));
  const paths = configPaths();
  fs.mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(paths.directory, 0o700);
  if (opts.disable) return disable(paths);

  const previous = readJson(paths.settings);
  const deviceId = opts.deviceId || previous?.deviceId || defaultDeviceId();
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(deviceId)) throw new Error('Invalid --device-id (letters, digits, . _ - ; max 128)');
  if (previous?.deviceId && previous.deviceId !== deviceId && !opts.force) {
    throw new Error('This user is already set up as device "' + previous.deviceId + '". Pass --force to rename it to "' + deviceId + '".');
  }
  const writeRoots = resolveRoots(opts.roots.length ? opts.roots : [os.homedir()]);
  if (!writeRoots.length) throw new Error('No existing root directory');
  const readRoots = [...writeRoots, ...resolveRoots(opts.readRoots).filter((r) => !writeRoots.includes(r))];
  const programs = [...new Set(['git', 'node', 'npm', 'npx', 'python3', ...opts.programs])];

  const settings = validateSettings({
    deviceId,
    deviceName: String(opts.name || previous?.deviceName || os.hostname()).slice(0, 120),
    installId: previous?.installId || crypto.randomBytes(16).toString('base64url'),
    hubUrl: 'wss://mcp.redcoweb.ir/agent/connect',
    localMcp: 'http://127.0.0.1:18787/mcp',
    manageLocalMcp: true,
    readRoots,
    writeRoots,
    allowedPrograms: programs,
    allowShell: opts.noShell ? false : (opts.allowShell || previous?.allowShell === true),
    allowKillAny: previous?.allowKillAny === true,
    processTimeoutMs: previous?.processTimeoutMs || 600000,
  });
  writeSecureJson(paths.settings, settings);
  if (!fs.existsSync(paths.tokenFile)) {
    fs.writeFileSync(paths.tokenFile, crypto.randomBytes(48).toString('base64url') + '\n', { mode: 0o600 });
    console.log('Generated a unique local MCP token (' + paths.tokenFile + ', mode 600).');
  }
  fs.chmodSync(paths.tokenFile, 0o600);
  writeSecureJson(paths.consent, { version: 1, enabled: true, deviceId, approvedAt: new Date().toISOString() });

  console.log('Device id:       ' + deviceId);
  console.log('Writable roots:  ' + writeRoots.join(', '));
  console.log('Programs:        ' + programs.join(', '));
  console.log('Shell execution: ' + (settings.allowShell ? 'ENABLED' : 'disabled (re-run with --allow-shell to enable)'));
  console.log('Install id:      ' + settings.installId);

  if (!opts.service) return;
  const nodeBin = process.execPath;
  let ok;
  if (process.platform === 'darwin') ok = installLaunchd(nodeBin);
  else ok = installSystemd(nodeBin) || installCron(nodeBin);
  if (!ok) throw new Error('Could not install autostart (no systemd --user, crontab or launchd available)');
  console.log('Disable: node ' + path.join(BASE, 'autoconnect', 'setup.js') + ' --disable');
}

try { main(); }
catch (error) { console.error('GodControl setup failed: ' + error.message); process.exitCode = 1; }
