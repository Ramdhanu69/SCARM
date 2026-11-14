# Windows PowerShell supervised process runner for SCRAM
# Restarts server on crash with backoff (1s, 2s, 5s cap), resets backoff after 60s uptime, stops cleanly on Ctrl+C.
$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
Set-Location $rootDir

# 1. Load .env if present
$envFile = Join-Path $rootDir ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $parts = $line.Split("=", 2)
            $k = $parts[0].Trim()
            $v = $parts[1].Trim().Trim('"').Trim("'")
            [Environment]::SetEnvironmentVariable($k, $v, "Process")
        }
    }
}

$env:NODE_ENV = if ($env:NODE_ENV) { $env:NODE_ENV } else { "production" }
$dataDir = if ($env:DATA_DIR) { $env:DATA_DIR } else { Join-Path $rootDir "data" }
$logDir = Join-Path $dataDir "logs"
if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

# 2. Build if dist is missing
if (-not (Test-Path "apps/server/dist/main.js")) {
    Write-Host "Building server TypeScript..." -ForegroundColor Cyan
    npm run build
}

Write-Host "========================================================" -ForegroundColor Cyan
Write-Host "    SCRAM SUPERVISED PROCESS RUNNER (Windows LAN)       " -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan
Write-Host "Press Ctrl+C to stop supervisor and server cleanly.`n"

$backoff = 1
$running = $true

while ($running) {
    $today = (Get-Date).ToString("yyyy-MM-dd")
    $logFile = Join-Path $logDir "server-$today.log"
    $startTime = Get-Date

    Write-Host "[$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))] [SUPERVISOR] Starting SCRAM server..." -ForegroundColor Green

    try {
        & node apps/server/dist/main.js 2>&1 | Tee-Object -FilePath $logFile -Append
        $exitCode = $LASTEXITCODE
    } catch {
        $exitCode = 1
    }

    $uptimeSec = ((Get-Date) - $startTime).TotalSeconds

    if ($exitCode -eq 0) {
        Write-Host "[$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))] [SUPERVISOR] Server exited cleanly (code 0). Stopping supervisor." -ForegroundColor Green
        break
    }

    if ($uptimeSec -ge 60) {
        $backoff = 1
    }

    $msg = "[$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))] [SUPERVISOR] Server crashed with exit code $exitCode (uptime: $([int]$uptimeSec)s). Restarting in $backoff s..."
    Write-Warning $msg
    Add-Content -Path $logFile -Value (ConvertTo-Json @{ t = (Get-Date).ToUniversalTime().ToString("o"); level = "error"; msg = $msg; exitCode = $exitCode }) -Encoding utf8

    Start-Sleep -Seconds $backoff
    $backoff = [Math]::Min($backoff * 2, 5)
}
