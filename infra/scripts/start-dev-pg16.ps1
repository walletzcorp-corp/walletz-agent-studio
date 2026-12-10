# Start Walletz Agent Studio dev PostgreSQL on port 5435
param(
    [string]$DataDir = "C:\Users\emman\Desktop\walletz-med\.pgdata16",
    [string]$LogFile = "C:\Users\emman\Desktop\walletz-med\.pgdata16\server.log",
    [int]$Port = 5435
)

$pgBin = "C:\Program Files\PostgreSQL\16\bin"
$pgCtl = "$pgBin\pg_ctl.exe"
$psql = "$pgBin\psql.exe"

# Read admin password from temp file
$passFile = "C:\Users\emman\Desktop\walletz-med\.local\pg16_init_pass.tmp"
$pgPass = (Get-Content $passFile -Raw).Trim()

# Start server
Write-Host "Starting PostgreSQL dev on port $Port..."
$env:PGPASSWORD = $pgPass
& $pgCtl start -D $DataDir -o "-p $Port -h 127.0.0.1" -l $LogFile -w
if ($LASTEXITCODE -ne 0) { Write-Error "Failed to start PostgreSQL"; exit 1 }

# Wait a moment
Start-Sleep -Seconds 2

# Create walletz user
Write-Host "Creating walletz user..."
& $psql -h 127.0.0.1 -p $Port -U postgres -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='walletz') THEN CREATE ROLE walletz LOGIN PASSWORD 'walletz_dev_password'; ELSE ALTER ROLE walletz WITH LOGIN PASSWORD 'walletz_dev_password'; END IF; END `$`$;"

# Create database
Write-Host "Creating walletz_dev database..."
& $psql -h 127.0.0.1 -p $Port -U postgres -c "SELECT 'CREATE DATABASE walletz_dev OWNER walletz' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='walletz_dev')" 2>&1 | Out-Null
& $psql -h 127.0.0.1 -p $Port -U postgres -tc "SELECT COUNT(*) FROM pg_database WHERE datname='walletz_dev'" | ForEach-Object {
    if ($_.Trim() -eq "0") {
        & $psql -h 127.0.0.1 -p $Port -U postgres -c "CREATE DATABASE walletz_dev OWNER walletz;"
    } else {
        Write-Host "Database walletz_dev already exists"
    }
}

# Install extensions
Write-Host "Installing extensions in walletz_dev..."
& $psql -h 127.0.0.1 -p $Port -U postgres -d walletz_dev -c "CREATE EXTENSION IF NOT EXISTS ""uuid-ossp""; CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS vector;"
& $psql -h 127.0.0.1 -p $Port -U postgres -d walletz_dev -c "GRANT ALL PRIVILEGES ON DATABASE walletz_dev TO walletz; GRANT ALL ON SCHEMA public TO walletz;"

$env:PGPASSWORD = ""
Write-Host "Dev PostgreSQL ready on port $Port" -ForegroundColor Green
