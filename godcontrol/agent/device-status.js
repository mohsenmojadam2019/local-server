'use strict';

/**
 * Ask the hub about this device id using the device's own OAuth credential.
 *   node agent/device-status.js --device-id ID [--install-id X] --check-available
 *   node agent/device-status.js --device-id ID [--install-id X] --wait 90
 * Exit codes: 0 ok, 3 device id used by another online machine, 4 not online
 * before the timeout, 1 other errors.
 */
const { getBearerToken } = require('./oauth');

const HUB_HTTP = (process.env.GODCONTROL_HUB_HTTP || 'https://mcp.redcoweb.ir').replace(/\/$/, '');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function status(deviceId, installId) {
  const url = new URL(HUB_HTTP + '/agent/status');
  url.searchParams.set('device_id', deviceId);
  if (installId) url.searchParams.set('install_id', installId);
  const token = await getBearerToken();
  const response = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
  if (!response.ok) throw new Error('Hub status check failed with HTTP ' + response.status);
  return response.json();
}

async function main() {
  const deviceId = arg('--device-id');
  const installId = arg('--install-id');
  if (!deviceId || !/^[A-Za-z0-9._-]{1,128}$/.test(deviceId)) throw new Error('--device-id is required (letters, digits, . _ -)');

  if (process.argv.includes('--check-available')) {
    const s = await status(deviceId, installId);
    if (!s.available) {
      console.error('Device id "' + deviceId + '" is already online from another machine on this account. Choose a different --device-id.');
      process.exitCode = 3;
      return;
    }
    console.log('Device id "' + deviceId + '" is available.');
    return;
  }

  const waitSeconds = Number(arg('--wait') || 0);
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const s = await status(deviceId, installId);
    if (s.online && s.sameInstall !== false) {
      console.log('Device "' + deviceId + '" is ONLINE on the GodControl hub (connected ' + s.connectedAt + ').');
      return;
    }
    if (s.online && s.sameInstall === false) {
      console.error('Device id "' + deviceId + '" is online from a different machine. Choose a unique --device-id.');
      process.exitCode = 3;
      return;
    }
    if (Date.now() >= deadline) {
      console.error('Device "' + deviceId + '" is not online yet. Check the autostart logs.');
      process.exitCode = 4;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
