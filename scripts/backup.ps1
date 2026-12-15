<#
.SYNOPSIS
  Creates a compressed PostgreSQL custom-format backup (-Fc) and rotates old backups.
.DESCRIPTION
  Reads DATABASE_URL from the environment or apps/api/.env / .env (never printing passwords),
  runs pg_dump in custom format inside the local Postgres container when targeting localhost
  (or directly with pg_dump for remote hosts), compresses to .dump.gz in backups/,
  keeps only the newest KeepCount backups (default 14), and appends a log line to backups/backup.log.
#>
[CmdletBinding()]
param(
  [int]$KeepCount = $(if ($env:BACKUP_KEEP_COUNT) { [int]$env:BACKUP_KEEP_COUNT } else { 14 }),
  [string]$ContainerName = $(if ($env:POSTGRES_CONTAINER) { $env:POSTGRES_CONTAINER } else { "whatsapp_postgres" }),
  [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
  $OutputDir = Join-Path $RepoRoot "backups"
}
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$LogFile = Join-Path $OutputDir "backup.log"

function Write-BackupLog {
  param([string]$Message)
  $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  $line = "[$ts] $Message"
  Write-Host $line
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

function Resolve-DatabaseUrl {
  if (-not [string]::IsNullOrWhiteSpace($env:DATABASE_URL)) {
    return $env:DATABASE_URL.Trim()
  }

  $candidates = @(
    (Join-Path $RepoRoot "apps\api\.env"),
    (Join-Path $RepoRoot ".env")
  )
  foreach ($envPath in $candidates) {
    if (Test-Path $envPath) {
      foreach ($rawLine in (Get-Content -Path $envPath -Encoding UTF8)) {
        $line = $rawLine.Trim()
        if ($line -match '^\s*DATABASE_URL\s*=\s*(.+)$') {
          $val = $Matches[1].Trim()
          if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            $val = $val.Substring(1, $val.Length - 2)
          }
          if (-not [string]::IsNullOrWhiteSpace($val)) {
            return $val
          }
        }
      }
    }
  }

  throw "DATABASE_URL is not set and could not be found in apps/api/.env or .env"
}

function Parse-DatabaseUri {
  param([string]$RawUrl)

  $uri = [System.Uri]$RawUrl
  if ($uri.Scheme -ne "postgresql" -and $uri.Scheme -ne "postgres") {
    throw "Unsupported DATABASE_URL scheme: $($uri.Scheme)"
  }

  $userInfo = $uri.UserInfo
  $dbUser = "postgres"
  $dbPass = ""
  if (-not [string]::IsNullOrWhiteSpace($userInfo)) {
    $parts = $userInfo.Split(":", 2)
    $dbUser = [System.Uri]::UnescapeDataString($parts[0])
    if ($parts.Length -gt 1) {
      $dbPass = [System.Uri]::UnescapeDataString($parts[1])
    }
  }

  $dbHost = $uri.Host
  $dbPort = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
  $dbName = $uri.AbsolutePath.TrimStart("/")
  if ([string]::IsNullOrWhiteSpace($dbName)) {
    throw "Database name missing in DATABASE_URL"
  }

  return @{
    Host = $dbHost
    Port = $dbPort
    User = $dbUser
    Password = $dbPass
    Database = $dbName
  }
}

$rawUrl = Resolve-DatabaseUrl
$db = Parse-DatabaseUri -RawUrl $rawUrl

$useContainer = $false
if ($db.Host -eq "localhost" -or $db.Host -eq "127.0.0.1") {
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  $runningContainer = (& docker ps --filter "name=^/$ContainerName$" --filter "status=running" --format "{{.Names}}" 2>$null)
  $dockerExit = $LASTEXITCODE
  $ErrorActionPreference = $prevPref
  if ($dockerExit -eq 0 -and ($runningContainer -contains $ContainerName -or $runningContainer -eq $ContainerName)) {
    $useContainer = $true
  }
}

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$safeDbName = ($db.Database -replace '[^a-zA-Z0-9_-]', '_')
$backupFileName = "${safeDbName}_${timestamp}.dump.gz"
$backupFilePath = Join-Path $OutputDir $backupFileName
$tempFilePath = "$backupFilePath.tmp"

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $true

if (-not [string]::IsNullOrEmpty($db.Password)) {
  $psi.EnvironmentVariables["PGPASSWORD"] = $db.Password
}

if ($useContainer) {
  $psi.FileName = "docker"
  $psi.Arguments = "exec -i -e PGPASSWORD $ContainerName pg_dump -h localhost -p 5432 -U $($db.User) -d $($db.Database) -Fc --no-owner --no-acl"
} else {
  $psi.FileName = "pg_dump"
  $psi.Arguments = "-h $($db.Host) -p $($db.Port) -U $($db.User) -d $($db.Database) -Fc --no-owner --no-acl"
}

$proc = New-Object System.Diagnostics.Process
$proc.StartInfo = $psi

try {
  if (-not $proc.Start()) {
    throw "Failed to start pg_dump process"
  }

  $stderrTask = $proc.StandardError.ReadToEndAsync()

  $outStream = [System.IO.File]::Create($tempFilePath)
  try {
    $gzipStream = New-Object System.IO.Compression.GZipStream($outStream, [System.IO.Compression.CompressionLevel]::Optimal)
    try {
      $proc.StandardOutput.BaseStream.CopyTo($gzipStream)
    } finally {
      $gzipStream.Dispose()
    }
  } finally {
    $outStream.Dispose()
  }

  $proc.WaitForExit()
  $stderrText = $stderrTask.Result

  if ($proc.ExitCode -ne 0) {
    throw "pg_dump failed with exit code $($proc.ExitCode): $stderrText"
  }

  $tmpInfo = Get-Item $tempFilePath
  if ($tmpInfo.Length -le 0) {
    throw "Backup file is empty"
  }

  Move-Item -Path $tempFilePath -Destination $backupFilePath -Force
} catch {
  if (Test-Path $tempFilePath) {
    Remove-Item $tempFilePath -Force -ErrorAction SilentlyContinue
  }
  Write-BackupLog "ERROR database=$($db.Database) host=$($db.Host):$($db.Port) message=$($_.Exception.Message)"
  throw
} finally {
  $proc.Dispose()
}

$finalInfo = Get-Item $backupFilePath

# Prune old backups, keeping only the last KeepCount matching .dump.gz files
$allBackups = Get-ChildItem -Path $OutputDir -Filter "${safeDbName}_*.dump.gz" -File |
  Sort-Object LastWriteTimeUtc -Descending

$deletedCount = 0
if ($KeepCount -gt 0 -and $allBackups.Count -gt $KeepCount) {
  $toDelete = $allBackups | Select-Object -Skip $KeepCount
  foreach ($oldFile in $toDelete) {
    Remove-Item -Path $oldFile.FullName -Force
    $deletedCount += 1
  }
}

$retainedCount = (Get-ChildItem -Path $OutputDir -Filter "${safeDbName}_*.dump.gz" -File).Count
$mode = if ($useContainer) { "docker:$ContainerName" } else { "direct" }

Write-BackupLog "SUCCESS mode=$mode database=$($db.Database) host=$($db.Host):$($db.Port) file=$backupFileName bytes=$($finalInfo.Length) retained=$retainedCount pruned=$deletedCount keep=$KeepCount"
