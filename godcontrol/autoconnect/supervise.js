'use strict';

// Minimal restart loop for machines without systemd --user or launchd
// (crontab @reboot fallback). Keeps autoconnect/launcher.js running.
const path = require('node:path');
const { spawn } = require('node:child_process');

const launcher = path.join(__dirname, 'launcher.js');
let stopping = false;
let child = null;
function start() {
  if (stopping) return;
  child = spawn(process.execPath, [launcher], { cwd: path.join(__dirname, '..'), stdio: 'inherit' });
  child.on('exit', (code) => {
    child = null;
    if (!stopping) setTimeout(start, code === 0 ? 1000 : 15000);
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { stopping = true; if (child) child.kill(signal); process.exit(0); });
}
start();
