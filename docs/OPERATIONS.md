# SCRAM Operations Runbook (Event Day)

This runbook covers physical network setup, puzzle pack generation, server deployment, crash recovery, and the standby laptop restore drill for live event execution.

---

## 1. Network Architecture & Station Setup

### Recommended Topology: Lab Ethernet
- Place Host Laptop and 50 team stations on an unmanaged Gigabit Ethernet switch or isolated VLAN.
- Assign Host Laptop a static IPv4 address (e.g. `192.168.1.100/24`, Gateway `192.168.1.1`).
- Avoid campus Wi-Fi guest networks due to **Client Isolation** (AP isolation blocks inter-device communication; see `deploy/FIREWALL.md`).

### Mobile Hotspot Caveats
- If running over a mobile hotspot or portable travel router:
  - Phone hotspots typically cap connections at 10–15 concurrent devices. Do NOT run 200 sockets over a phone hotspot.
  - Dedicated Wi-Fi 6 travel routers (e.g., Netgear Nighthawk, GL.iNet Flint) can handle 100+ clients with client isolation explicitly disabled.

---

## 2. Event Puzzle Generation Drill

Packs must be generated fresh with a secret high-entropy master seed prior to player arrival.

### Quick Setup with `init-event`
Use `npm run init-event --gen-seed` to create `.env` with strong random secrets (JWT_SECRET, ADMIN_TOKEN) and a 256-bit generator seed in `data/secrets/master_seed.txt`:
```powershell
npm run init-event --gen-seed
```

### Full Event Pack Generation Workflow
```powershell
# Windows PowerShell:
npm run import-teams -- data/teams.csv
npm run export-seeds
npm run gen:event
```

```bash
# Linux / bash:
npm run import-teams -- data/teams.csv
npm run export-seeds
npm run gen:event
```
`gen:event` automatically reads `data/secrets/master_seed.txt` (or `$env:SCRAM_MASTER_SEED` / `$SCRAM_MASTER_SEED`).

### Preflight Verification
Before starting the event, run the preflight verification script:
```powershell
npm run preflight -- --expect 50
```
This runs 14 automated health and readiness checks (database existence, team counts, pack validity, absence of dev artifacts/answers, dialogue presence, port availability, firewall rule, and backup directory permissions).

Verify generation reports in `data/packs/reports/`:
Ensure `difficulty_report.json` shows mode `event`, valid fingerprint, 0 shared orders, and balanced budgets.

---

## 3. Server Startup Checklist

1. **Firewall**: Ensure TCP port 3000 is open in inbound firewall (`deploy/start-lan.ps1` checks this).
2. **Environment**:
   ```bash
   NODE_ENV=production
   PORT=3000
   JWT_SECRET="<generate-random-32-char-string>"
   ADMIN_TOKEN="<generate-random-32-char-string>"
   SCREEN_KEY="reactor-big-screen-key"
   TIME_SCALE=1
   ```
3. **Start**:
   ```powershell
   # Windows PowerShell
   powershell -File deploy/start-lan.ps1
   ```
4. **Spectator Screen**: Open `http://<LAN-IP>:3000/screen?key=reactor-big-screen-key` on the auditorium projector.
5. **Admin Operator**: Keep `http://localhost:3000/admin` open on the host laptop.

---

## 4. Standby Laptop Hot-Restore Drill

A secondary standby laptop must be ready to take over within 60 seconds if the primary host laptop fails.

### Pre-Event Sync (Standby Laptop)
1. Clone repository, run `npm install` and `npm run build`.
2. Copy `data/packs/` from primary laptop to standby laptop.

### Live Backup Cadence & Retention
- SCRAM auto-snapshots active rooms every 5 seconds into `data/scram.db`.
- The server automatically creates hot database backups every 10 minutes in production (`BACKUP_EVERY_MIN=10`, prune retention `BACKUP_KEEP=24` copies) under `data/backups/scram-backup-<timestamp>.db`.
- Manual backups can be taken at any time without downtime:
  ```bash
  npm run backup -- --keep 24
  ```
- Backups use SQLite's online `VACUUM INTO` command, capturing a consistent checkpoint while the event is running.
- Sync latest backup file to standby laptop USB drive or shared LAN folder.

### Supervised Startup & Crash Resilience
To ensure continuous operation without manual intervention if Node encounters an unexpected error:
```powershell
# Run supervised mode directly or via start-lan:
powershell -File deploy/start-lan.ps1 -Supervised
# Or directly:
powershell -File deploy/run-supervised.ps1
```
- **Crash Recovery**: If the server exits non-zero, the supervisor restarts it with exponential backoff (1s, 2s, 5s cap). If the server was up for >= 60 seconds before dying, backoff resets to 1s.
- **Clean Stop**: Pressing `Ctrl+C` terminates the supervisor and shuts down the server cleanly without restarting.
- **Linux systemd**: `deploy/scram.service` configures `Restart=always` and `RestartSec=3s`.

### Production File Logging & Sanitization
- When `NODE_ENV=production` (and `LOG_FILE!=0`), structured JSON logs are written to `data/logs/server-YYYY-MM-DD.log`.
- **Sanitization**: Passwords, tokens, JWTs, answers, and keys are automatically replaced with `[REDACTED]`.
- **Rotation**: Logs rotate daily and files older than 7 days are automatically pruned.
- Inspect recent logs:
  ```powershell
  Get-Content -Tail 50 -Wait data/logs/server-$(Get-Date -Format 'yyyy-MM-dd').log
  ```

### Database Integrity & PRAGMA integrity_check
On startup, the server automatically checks SQLite integrity (`PRAGMA integrity_check`).
- If corruption is detected, in production the server **refuses to start** to prevent data degradation.
- **Recovery Procedure**:
  1. Inspect available backups in `data/backups/`.
  2. Restore the latest known good backup:
     ```powershell
     npm run restore -- data/backups/scram-backup-<latest>.db
     ```
  3. Start the server again.

### Monitoring Health & Operator Metrics
- Liveness check (public): `GET /api/health` returns `{ ok: true, uptimeSec, rooms, tick, lastBackupAt }`.
- Detailed operational metrics (admin only): `GET /api/admin/metrics` returns connected socket counts per namespace, team distribution across phases, memory (RSS/heap), event-loop lag p95, snapshot age, event queue length, and DB file size.
- Audit trail (admin only): `GET /api/admin/audit?limit=200` returns the persistent history of operator mutations.

### Emergency Failover Procedure (Primary Host Dies)
1. Unplug Ethernet cable from primary laptop; plug into standby laptop.
2. Assign standby laptop the **same static IP address** (`192.168.1.100`).
3. Restore database on standby laptop:
   ```bash
   npm run restore -- path/to/latest/scram-<timestamp>.db
   ```
4. Start server on standby laptop:
   ```powershell
   powershell -File deploy/start-lan.ps1
   ```
5. Player sockets and the spectator screen will automatically reconnect within 1–2 seconds. No logins or passwords need re-entry; all game timers, reactor instabilities, puzzle states, and inventory remain exactly where the snapshot was taken.

---

## 5. Live In-Game Operator Interventions

Use the admin CLI or REST endpoint from the operator station:

```bash
# Open or close lobby gate
npm run admin -- gate open
npm run admin -- gate close

# Pause all teams (e.g. for emergency announcement)
npm run admin -- pause
npm run admin -- resume

# Pause single team (e.g. spilled drink or hardware swap)
npm run admin -- pause team-14
npm run admin -- resume team-14

# Grant time compensation to a team (+5 minutes)
npm run admin -- add-time team-14 5

# Broadcast server announcement banner to all player consoles
npm run admin -- announce "5 minutes remaining before scheduled grid disconnect"

# Live terminal monitoring dashboard (refreshes every 2s)
npm run admin -- watch

# Check who is connected on a specific team
npm run admin -- who team-14

# Query administrative audit trail
npm run admin -- audit --limit 50

# Export complete event deliverables (results.csv, summary.json, per-team blackboxes)
npm run admin -- export-all

# Emergency force-start a team stuck in lobby
npm run admin -- force-start team-08

# MURPHY's sabotages: switches, load shedding, start cap and the rooms running one
npm run admin -- sabotage status

# Stop (or allow again) NEW sabotages, all of them or one id. Effective at once and kept over a restart.
# Ids: fakeVictory, humiliationLock, consoleShuffle, privateLies
npm run admin -- sabotage off
npm run admin -- sabotage on
npm run admin -- sabotage off privateLies

# End every running sabotage now with no penalty (add an id to end only that one)
npm run admin -- sabotage cancel-all
```

If the laptop is struggling, `sabotage off` first. The server also stops starting new sabotages by itself while its event loop is lagging (`sabotage status` shows it).

---

## 6. Public Deployment (Tailscale Funnel)

Serves remote players straight from the host laptop, with no router changes. Tailscale Funnel is an HTTPS reverse proxy from `https://<laptop>.<tailnet>.ts.net` to `localhost:3000`. One Node process serves the built client, the REST API and Socket.IO (`/play`, `/screen`, `/admin`).

### Tailscale setup (once)
1. Install Tailscale on the host laptop and sign in.
2. In the Tailscale admin console, open the DNS page and turn on **MagicDNS** and **HTTPS Certificates**.
3. Allow Funnel for the laptop: the first `tailscale funnel --bg 3000` prints a link that enables it (it adds the `funnel` attribute to your access policy).
4. Create `.env` with `npm run init-event`, and keep `SCREEN_KEY` set. With an empty `SCREEN_KEY` anyone with the link can watch `/screen`. Do not set `PUBLIC_URL` by hand: the start script takes it from Tailscale.

### Start and stop
```powershell
powershell -File scripts\start-public.ps1   # checks Tailscale and port 3000, starts the server, opens Funnel, prints the links
powershell -File scripts\stop-public.ps1    # funnel reset, then stops the server
```
- The server runs in its own "SCRAM server" window. Press `Ctrl+C` there for a clean shutdown (final snapshot) before running the stop script. The stop script force-stops what is left; state is snapshotted every 5 s.
- Without the scripts: `npm run start:prod` (builds shared, server and client, then starts), then `tailscale funnel --bg 3000`.
- Startup prints the public, `/screen` and `/admin` links. It refuses to start in production if `ADMIN_TOKEN` or `JWT_SECRET` is missing or still an example value.
- `GET /healthz` is an unauthenticated liveness probe (`{ "ok": true }`).

### Host laptop
- Wired Ethernet, not Wi-Fi, and plugged into power.
- Windows power settings: Sleep **Never** on battery and plugged in, lid close action "Do nothing". Pause Windows Update for the event.
- No inbound firewall rule is needed: Funnel reaches the server over loopback.
- Everything is served with `no-store` headers and the login token lives in memory only, so a reload sends a player (and the admin page) back to the login. Email and username are remembered, the password is not.

### Rehearsal checklist
- [ ] `npm run preflight -- --expect 50` passes and a fresh backup exists (`npm run backup`).
- [ ] `scripts\start-public.ps1` ends with three links and "The public link answers".
- [ ] From a phone on mobile data (not the venue Wi-Fi): open the player link, log in with a test team, claim a role.
- [ ] Open `/screen?key=<SCREEN_KEY>` on the projector machine and `/admin` on the operator machine; the admin token is asked for and accepted.
- [ ] Log in 10+ players at once, some behind the same Wi-Fi: nobody sees "Too fast".
- [ ] Submit an answer and download a puzzle file over mobile data.
- [ ] Reload a player tab (back to login, same team state), then switch a phone's Wi-Fi off and on (it reconnects on its own).
- [ ] Leave the laptop idle for 30 minutes: it stays awake and the link still answers.
- [ ] `scripts\stop-public.ps1`: the public link stops answering and port 3000 is free.
