# SCRAM Network & Firewall Configuration

## 1. Windows Host (Local Lab Laptop)

To allow incoming connections from player laptops on the same Wi-Fi/Ethernet network:

Open **PowerShell as Administrator** and run:
```powershell
New-NetFirewallRule -DisplayName "SCRAM Event Server" -Direction Inbound -LocalPort 3000 -Protocol TCP -Action Allow
```

To remove the rule after the event:
```powershell
Remove-NetFirewallRule -DisplayName "SCRAM Event Server"
```

## 2. Linux Host (UFW / iptables)

```bash
# UFW
sudo ufw allow 3000/tcp comment 'SCRAM Event Server'

# Or iptables
sudo iptables -A INPUT -p tcp --dport 3000 -j ACCEPT
```

---

## 3. Critical Campus Wi-Fi Trap: Client Isolation

### The Problem
Most university, corporate, and campus Wi-Fi networks enable **Client Isolation** (also known as *AP Isolation*, *Station Isolation*, or *Guest Mode*). 
- When Client Isolation is enabled, laptops connected to the same Wi-Fi SSID cannot send TCP/IP packets to each other.
- The host laptop can reach the internet, player laptops can reach the internet, but players **cannot reach `http://<host-ip>:3000`**.

### How to Diagnose Before the Event
1. Connect Host Laptop and one Player Laptop to the target network.
2. Check Host IP via `ipconfig` (Windows) or `ip a` (Linux), e.g. `10.105.42.15`.
3. From the Player Laptop terminal:
   ```bash
   ping 10.105.42.15
   curl -I http://10.105.42.15:3000/api/health
   ```
4. If ping/curl times out or reports "Host unreachable" despite the firewall being open, **Client Isolation is active**.

### Recommended Fallbacks for Event Day
1. **Lab Ethernet Switch (Best)**: Plug host and player stations into an unmanaged Gigabit switch with static IPs (`192.168.1.x/24`). Zero packet drops, zero jitter, immune to Wi-Fi interference.
2. **Dedicated Event Travel Router**: Bring a portable Wi-Fi 6 router (e.g., GL.iNet, TP-Link). Connect all participants to the private SSID.
3. **VPS Fallback**: Deploy SCRAM on a cloud VPS (e.g., DigitalOcean, Hetzner, AWS) behind Caddy (`deploy/Caddyfile`). All players connect over outbound HTTPS/WSS, bypassing local network isolation entirely.
