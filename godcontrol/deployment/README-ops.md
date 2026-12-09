# GodControl production ops (redcoweb server)

Production layout on the server:

| What | Where |
| --- | --- |
| Checkout (git, root:godcontrol, o-rwx) | `/opt/godcontrol-public/source` (app in `godcontrol/`) |
| Hub unit | `godcontrol-public.service` (127.0.0.1:19091, internal agents 19093) -> `https://mcp.redcoweb.ir` |
| Auth unit | `godcontrol-auth.service` (127.0.0.1:19092) -> `https://auth.redcoweb.ir` |
| Secrets/config (not in git) | `/etc/godcontrol/*` |
| Deploy script | `/opt/godcontrol-public/deploy.sh` (from `deployment/deploy.sh`) |
| Watchdog | `/usr/local/sbin/godcontrol-watchdog` + `godcontrol-watchdog.{service,timer}` |
| Restart limits | `/etc/systemd/system/godcontrol-{auth,public}.service.d/10-restart-limits.conf` |
| Watchdog log | journal (`journalctl -t godcontrol-watchdog`) + `/var/log/godcontrol-watchdog.log` |

## Deploy

```sh
sudo /opt/godcontrol-public/deploy.sh                       # redeploy current branch tip
sudo /opt/godcontrol-public/deploy.sh feat/some-branch --test
sudo /opt/godcontrol-public/deploy.sh <sha> --dry-run       # show changed files only
```

It fetches, checks out the ref, runs `npm ci --omit=dev` and `npm run check` (and `npm test` with
`--test`), restarts the hub (and auth only when `auth/`, `shared/` or the lockfile changed, or with
`--restart-auth`), then requires 200 from the local and public hub `/health` and auth OIDC discovery.
Any failure checks the previous commit back out, reinstalls, restarts and re-verifies.
Logs go to stdout and `journalctl -t godcontrol-deploy`.

Do not edit files in the checkout by hand: the script refuses to deploy over local changes.

## Install / update the ops files

```sh
cd /opt/godcontrol-public/source/godcontrol/deployment
sudo install -m 750 deploy.sh /opt/godcontrol-public/deploy.sh
sudo install -m 755 godcontrol-watchdog.sh /usr/local/sbin/godcontrol-watchdog
for u in auth public; do sudo install -D -m 644 systemd/godcontrol-$u.service.d/10-restart-limits.conf \
  /etc/systemd/system/godcontrol-$u.service.d/10-restart-limits.conf; done
sudo install -m 644 systemd/godcontrol-watchdog.service systemd/godcontrol-watchdog.timer /etc/systemd/system/
sudo install -m 644 logrotate-godcontrol-watchdog /etc/logrotate.d/godcontrol-watchdog
sudo systemctl daemon-reload && sudo systemctl enable --now godcontrol-watchdog.timer
```

Remove: `systemctl disable --now godcontrol-watchdog.timer`, delete the files above, `daemon-reload`.

## Why (incident 2026-11-15 .. 2026-12-08)

On 2026-11-15 11:23 UTC a disk-cleanup session ran
`sudo find /opt -mindepth 1 -maxdepth 1 ! -path /opt/redcoweb -exec rm -rf -- {} +`, which deleted
`/opt/godcontrol-public` (and every other `/opt` app except redcoweb). The hub and auth kept running
from memory. On 2026-12-04 06:36 UTC unattended-upgrades (OpenSSL) restarted auth through
needrestart; it then failed `200/CHDIR` every ~3 s for four days (~114k restarts, never tripping the
default 5-in-10s start limit) and `auth.redcoweb.ir` returned 503 until the checkout was restored on
2026-12-08.

What changed:
- Start limits plus backoff: a missing directory or a broken build now ends in `failed` after a few
  minutes, where `systemctl --failed` shows it.
- The watchdog probes both public endpoints every 5 minutes. It restarts a failed service once (after
  `reset-failed`) and won't restart it again until it has been healthy. It does not restart when
  only the public check fails (nginx/TLS), or when the checkout is missing, because a restart can't fix either.
- Default ACLs under `/opt/godcontrol-public` no longer give `other` rwx to new files.
- Not done on purpose: `chattr +i`. Root `rm -rf` still empties a directory that only has an
  immutable parent, so it would not have prevented this incident, and it would break git and npm
  deploys. Recovery is `git clone` + `npm ci --omit=dev` (see the deployment notes). Commands that
  clean up the whole `/opt` must list what they delete; never use a deny-list.
