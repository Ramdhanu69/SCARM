# Takes SCRAM off the internet and stops the server that scripts\start-public.ps1 started.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$port = 3000
$pidFile = Join-Path $root 'data\public-server.pid'

# 1. Close the public link first, so nobody reaches a half-stopped server
$found = Get-Command tailscale -ErrorAction SilentlyContinue
$tailscale = if ($found) { $found.Source } elseif (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe") { "$env:ProgramFiles\Tailscale\tailscale.exe" } else { $null }
if ($tailscale) {
    & $tailscale funnel reset
    if ($LASTEXITCODE -eq 0) { Write-Host '[OK] Tailscale Funnel reset: the public link is closed' -ForegroundColor Green }
    else { Write-Warning 'tailscale funnel reset failed. Check "tailscale funnel status" and reset it by hand.' }
} else {
    Write-Warning 'Tailscale not found, so Funnel was not reset.'
}

# 2. Stop the server window started by start-public.ps1 (and the node process inside it)
if (Test-Path $pidFile) {
    $windowPid = [int](Get-Content $pidFile -TotalCount 1)
    if (Get-Process -Id $windowPid -ErrorAction SilentlyContinue) { taskkill /PID $windowPid /T /F | Out-Null }
    Remove-Item $pidFile -Force
}

# 3. Anything of ours still listening on the port (a server started by hand)
$listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
    $proc = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq 'node') { taskkill /PID $proc.Id /T /F | Out-Null }
    else { Write-Warning "Port $port is still held by '$($proc.ProcessName)' (PID $($listener.OwningProcess)); it is not a node server, so it was left alone." }
}

Start-Sleep -Seconds 1
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { Write-Warning "Port $port is still in use." }
else { Write-Host "[OK] Port $port is free: the server is stopped" -ForegroundColor Green }
