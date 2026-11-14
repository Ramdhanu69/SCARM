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

Packs must be generated fresh with a secret high-entropy master seed prior to player arrival:

```bash
# 1. Ensure team CSV is imported into DB
npm run import-teams -- data/teams.csv

# 2. Export deterministic team seed mappings
npm run export-seeds

# 3. Generate event packs (DO NOT emit answers in production!)
export SCRAM_MASTER_SEED="reactor-bravo-7734-whiskey-echo"
npm run gen:event

# 4. Verify generation reports in data/packs/reports/
# Ensure difficulty_report.json shows 0 shared orders and balanced budgets
```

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

### Live Backup Cadence
- SCRAM auto-snapshots active rooms every 5 seconds into `data/scram.db`.
- Run hot backup script every 15 minutes or via cron:
  ```bash
  npm run backup
  ```
  Copies consistent snapshot to `data/backups/scram-<timestamp>.db`.
- Sync latest backup file to standby laptop USB drive or shared LAN folder.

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

# Emergency force-start a team stuck in lobby
npm run admin -- force-start team-08
```
