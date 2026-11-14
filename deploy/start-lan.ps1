# Windows PowerShell LAN startup script for SCRAM
param([switch]$Supervised)
$ErrorActionPreference = "Stop"

Write-Host "========================================================" -ForegroundColor Cyan
Write-Host "         SCRAM REACTOR EVENT SERVER — LAN STARTUP       " -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan

# 1. Verify Node.js version
try {
    $nodeVersionRaw = node -v
    $nodeMajor = [int]($nodeVersionRaw -replace '^v(\d+)\..*', '$1')
    if ($nodeMajor -lt 22) {
        Write-Warning "Node.js 22+ recommended. Current: $nodeVersionRaw"
    } else {
        Write-Host "[OK] Node.js $nodeVersionRaw detected" -ForegroundColor Green
    }
} catch {
    Write-Error "Node.js is not found in PATH. Install Node.js 22+ to continue."
    exit 1
}

# 2. Port check
$port = if ($env:PORT) { [int]$env:PORT } else { 3000 }
$tcpConn = Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue
if ($tcpConn) {
    Write-Error "Port $port is already in use by process $($tcpConn.OwningProcess[0]). Stop that process first."
    exit 1
}
Write-Host "[OK] Port $port is available" -ForegroundColor Green

# 3. Detect and display LAN IPv4 addresses
$lanIps = Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
    $_.InterfaceAlias -notmatch "Loopback|vEthernet|VirtualBox|VMware" -and $_.IPAddress -notmatch "^127\." -and $_.IPAddress -notmatch "^169\.254\."
} | Select-Object -ExpandProperty IPAddress

Write-Host "`nServer Access URLs:" -ForegroundColor Yellow
Write-Host "  Localhost:   http://localhost:$port"
foreach ($ip in $lanIps) {
    Write-Host "  LAN IP:      http://${ip}:$port"
    Write-Host "  Big Screen:  http://${ip}:$port/screen"
    Write-Host "  Admin Page:  http://${ip}:$port/admin"
}

Write-Host "`nFirewall Reminder:" -ForegroundColor Magenta
Write-Host "  If LAN players cannot connect, run deploy/FIREWALL.md rule:"
Write-Host "  New-NetFirewallRule -DisplayName 'SCRAM Server' -Direction Inbound -LocalPort $port -Protocol TCP -Action Allow`n"

# 4. Start Server
$env:NODE_ENV = "production"
if (-not (Test-Path "apps/server/dist/main.js")) {
    Write-Host "Building server TypeScript..." -ForegroundColor Cyan
    npm run build
}

if ($Supervised) {
    Write-Host "Delegating to supervised process runner...`n" -ForegroundColor Green
    & "$PSScriptRoot\run-supervised.ps1"
} else {
    Write-Host "Starting SCRAM server on port $port... (Press Ctrl+C to stop)`n" -ForegroundColor Green
    node apps/server/dist/main.js
}
