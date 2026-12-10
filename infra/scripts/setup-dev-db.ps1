# Walletz Agent Studio — Dev Database Setup Runner
# Run this script once to create/fix the walletz user and database
#
# Usage:
#   .\infra\scripts\setup-dev-db.ps1
#   (will prompt for postgres superuser password)

$pgBin = "C:\Program Files\PostgreSQL\16\bin"
$scriptPath = Join-Path $PSScriptRoot "setup-dev-db.sql"

if (-not (Test-Path $pgBin)) {
    Write-Error "PostgreSQL 16 not found at $pgBin"
    exit 1
}

Write-Host "Walletz Agent Studio — Dev Database Setup" -ForegroundColor Cyan
Write-Host "This will create/reset the 'walletz' user and 'walletz_dev' database" -ForegroundColor Yellow
Write-Host ""

# Prompt for postgres password securely (not stored anywhere)
$pgPass = Read-Host "Enter your postgres superuser password" -AsSecureString
$pgPassPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pgPass)
)

$env:PGPASSWORD = $pgPassPlain

Write-Host "Testing connection..." -ForegroundColor Gray
$testResult = & "$pgBin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -c "SELECT 1 AS connected;" 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Error "Connection failed. Check your postgres password and try again."
    Remove-Variable pgPassPlain
    $env:PGPASSWORD = ""
    exit 1
}

Write-Host "Connection OK. Running setup script..." -ForegroundColor Green
& "$pgBin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -f $scriptPath 2>&1

$exitCode = $LASTEXITCODE
$env:PGPASSWORD = ""
Remove-Variable pgPassPlain

if ($exitCode -eq 0) {
    Write-Host ""
    Write-Host "Setup complete!" -ForegroundColor Green
    Write-Host "Now run: pnpm db:migrate" -ForegroundColor Cyan
} else {
    Write-Error "Setup script failed with exit code $exitCode"
    exit $exitCode
}
