# Starts SCRAM in production and publishes it on the internet with Tailscale Funnel.
# Stop it again with scripts\stop-public.ps1. See docs\OPERATIONS.md, "Public deployment".
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = 3000
$pidFile = Join-Path $root 'data\public-server.pid'

# 1. Tailscale installed and signed in
$found = Get-Command tailscale -ErrorAction SilentlyContinue
$tailscale = if ($found) { $found.Source } elseif (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe") { "$env:ProgramFiles\Tailscale\tailscale.exe" } else { $null }
if (-not $tailscale) { throw 'Tailscale is not installed. Install it from https://tailscale.com/download, sign in, then run this script again.' }
$status = (& $tailscale status --json) | ConvertFrom-Json
if ($status.BackendState -ne 'Running') { throw "Tailscale is not signed in (state: $($status.BackendState)). Open the Tailscale app, sign in, then run this script again." }
$dnsName = "$($status.Self.DNSName)".TrimEnd('.')
if (-not $dnsName) { throw 'This device has no MagicDNS name. Enable MagicDNS and HTTPS certificates in the Tailscale admin console (DNS page).' }
Write-Host "[OK] Tailscale is running as $dnsName" -ForegroundColor Green

# 2. Project and port
if (-not (Test-Path (Join-Path $root '.env'))) { throw '.env not found. Run "npm run init-event" to create it with fresh secrets.' }
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $port is already in use. Run scripts\stop-public.ps1, or close whatever is using it."
}
Write-Host "[OK] Port $port is free" -ForegroundColor Green

# 3. Server in its own window: build the client, then serve everything on $port. Ctrl+C in that window stops it cleanly.
$env:PORT = "$port"
$env:PUBLIC_URL = "https://$dnsName"
$server = Start-Process -FilePath cmd.exe -ArgumentList '/k', 'title SCRAM server && npm run start:prod' -WorkingDirectory $root -PassThru
Set-Content -Path $pidFile -Value $server.Id
Write-Host 'Building and starting the server (first start takes a minute)...'
$deadline = (Get-Date).AddSeconds(180)
$healthy = $false
while (-not $healthy -and (Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    try { $healthy = (Invoke-RestMethod -Uri "http://127.0.0.1:$port/healthz" -TimeoutSec 2).ok -eq $true } catch { $healthy = $false }
}
if (-not $healthy) { throw 'The server did not become healthy in 180 s. Read the error in the "SCRAM server" window.' }
Write-Host '[OK] Server is healthy' -ForegroundColor Green

# 4. Funnel (stays configured after this script exits)
& $tailscale funnel --bg $port
if ($LASTEXITCODE -ne 0) { throw 'tailscale funnel failed. If it printed a link to enable Funnel, open it, enable Funnel for this device, then run this script again.' }

# 5. Links. A best-effort check from here; it can take a minute for the public name to resolve.
$public = "https://$dnsName"
try { $reachable = (Invoke-RestMethod -Uri "$public/healthz" -TimeoutSec 10).ok -eq $true } catch { $reachable = $false }
if ($reachable) { Write-Host '[OK] The public link answers' -ForegroundColor Green } else { Write-Warning 'The public link did not answer yet. Wait a minute and open it from a phone on mobile data.' }
Write-Host ''
Write-Host "Players:     $public"
Write-Host "Big screen:  $public/screen   (add ?key=<SCREEN_KEY from .env> if one is set)"
Write-Host "Admin:       $public/admin"
Write-Host ''
Write-Host 'Stop everything with: powershell -File scripts\stop-public.ps1'
