<#
.SYNOPSIS
  Tests restoring the newest backup into a temporary database, runs sanity checks, and drops the temp DB.
.DESCRIPTION
  Never touches the real database. Resolves connection details from DATABASE_URL (env or .env)
  without printing passwords, restores backups/*.dump.gz (or *.dump) into restore_test_<ts>_<id>,
  prints table counts and the latest order timestamp, then always drops the temporary database.
#>
[CmdletBinding()]
param(
  [string]$BackupFile = "",
  [string]$ContainerName = $(if ($env:POSTGRES_CONTAINER) { $env:POSTGRES_CONTAINER } else { "whatsapp_postgres" }),
  [string]$BackupDir = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($BackupDir)) {
  $BackupDir = Join-Path $RepoRoot "backups"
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

  return @{
    Host = $dbHost
    Port = $dbPort
    User = $dbUser
    Password = $dbPass
    Database = $dbName
  }
}

function Invoke-PgTool {
  param(
    [string]$Tool,
    [string]$ToolArgs,
    [hashtable]$Db,
    [bool]$UseContainer,
    [string]$Container
  )

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  if (-not [string]::IsNullOrEmpty($Db.Password)) {
    $psi.EnvironmentVariables["PGPASSWORD"] = $Db.Password
  }

  if ($UseContainer) {
    $psi.FileName = "docker"
    $psi.Arguments = "exec -i -e PGPASSWORD $Container $Tool $ToolArgs"
  } else {
    $psi.FileName = $Tool
    $psi.Arguments = $ToolArgs
  }

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) {
      throw "Failed to start $Tool"
    }
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    if ($proc.ExitCode -ne 0) {
      throw "$Tool failed (exit $($proc.ExitCode)): $stderr"
    }
    return $stdout
  } finally {
    $proc.Dispose()
  }
}

# Locate newest backup file
if ([string]::IsNullOrWhiteSpace($BackupFile)) {
  if (-not (Test-Path $BackupDir)) {
    throw "Backups directory not found: $BackupDir"
  }
  $newest = Get-ChildItem -Path $BackupDir -File |
    Where-Object { $_.Name -like "*.dump.gz" -or $_.Name -like "*.dump" } |
    Sort-Object LastWriteTimeUtc -Descending |
    Select-Object -First 1
  if (-not $newest) {
    throw "No backup files (*.dump.gz or *.dump) found in $BackupDir"
  }
  $BackupFile = $newest.FullName
} elseif (-not (Test-Path $BackupFile)) {
  throw "Backup file not found: $BackupFile"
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

$targetHost = if ($useContainer) { "localhost" } else { $db.Host }
$targetPort = if ($useContainer) { 5432 } else { $db.Port }

$suffix = "{0}_{1}" -f (Get-Date -Format "yyyyMMdd_HHmmss"), (Get-Random -Minimum 1000 -Maximum 9999)
$tempDb = "restore_test_$suffix"
if ($tempDb -eq $db.Database) {
  throw "Safety abort: temporary database name matches target database"
}

$mode = if ($useContainer) { "docker:$ContainerName" } else { "direct" }
Write-Host "Starting restore test..."
Write-Host "  Mode: $mode ($($db.Host):$($db.Port))"
Write-Host "  Backup: $(Split-Path -Leaf $BackupFile)"
Write-Host "  Temporary DB: $tempDb (real DB '$($db.Database)' will NOT be touched)"

$tempDbCreated = $false
try {
  # 1. Create empty temporary database
  $createSql = "CREATE DATABASE `"$tempDb`";"
  Invoke-PgTool -Tool "psql" -ToolArgs "-h $targetHost -p $targetPort -U $($db.User) -d postgres -v ON_ERROR_STOP=1 -c `"$createSql`"" -Db $db -UseContainer $useContainer -Container $ContainerName | Out-Null
  $tempDbCreated = $true

  # 2. Stream decompressed archive into pg_restore on the temporary database
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  if (-not [string]::IsNullOrEmpty($db.Password)) {
    $psi.EnvironmentVariables["PGPASSWORD"] = $db.Password
  }

  $restoreArgs = "-h $targetHost -p $targetPort -U $($db.User) -d $tempDb --no-owner --no-acl --exit-on-error"
  if ($useContainer) {
    $psi.FileName = "docker"
    $psi.Arguments = "exec -i -e PGPASSWORD $ContainerName pg_restore $restoreArgs"
  } else {
    $psi.FileName = "pg_restore"
    $psi.Arguments = $restoreArgs
  }

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) {
      throw "Failed to start pg_restore"
    }

    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()

    $inStream = [System.IO.File]::OpenRead($BackupFile)
    try {
      if ($BackupFile.EndsWith(".gz", [System.StringComparison]::OrdinalIgnoreCase)) {
        $gzipStream = New-Object System.IO.Compression.GZipStream($inStream, [System.IO.Compression.CompressionMode]::Decompress)
        try {
          $gzipStream.CopyTo($proc.StandardInput.BaseStream)
        } finally {
          $gzipStream.Dispose()
        }
      } else {
        $inStream.CopyTo($proc.StandardInput.BaseStream)
      }
    } finally {
      $inStream.Dispose()
      $proc.StandardInput.Close()
    }

    $proc.WaitForExit()
    $null = $stdoutTask.Result
    $restoreErr = $stderrTask.Result

    if ($proc.ExitCode -ne 0) {
      throw "pg_restore failed (exit $($proc.ExitCode)): $restoreErr"
    }
  } finally {
    $proc.Dispose()
  }

  # 3. Run sanity queries on the temporary database
  $sanitySql = @"
SELECT 'restaurants' AS table_name, COUNT(*) AS row_count FROM restaurants
UNION ALL SELECT 'users', COUNT(*) FROM users
UNION ALL SELECT 'customers', COUNT(*) FROM customers
UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items
UNION ALL SELECT 'orders', COUNT(*) FROM orders
UNION ALL SELECT 'order_items', COUNT(*) FROM order_items
UNION ALL SELECT 'order_events', COUNT(*) FROM order_events
UNION ALL SELECT 'payment_proofs', COUNT(*) FROM payment_proofs
UNION ALL SELECT 'messages', COUNT(*) FROM messages
ORDER BY table_name;
SELECT MAX(created_at) AS latest_order_at, COUNT(*) AS total_orders FROM orders;
"@
  $sanitySqlOneLine = ($sanitySql -replace "\r?\n", " ").Trim()
  $sanityOut = Invoke-PgTool -Tool "psql" -ToolArgs "-h $targetHost -p $targetPort -U $($db.User) -d $tempDb -v ON_ERROR_STOP=1 -c `"$sanitySqlOneLine`"" -Db $db -UseContainer $useContainer -Container $ContainerName

  Write-Host "`nSanity check results on ${tempDb}:"
  Write-Host $sanityOut.TrimEnd()
} finally {
  if ($tempDbCreated) {
    $dropSql = "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$tempDb' AND pid <> pg_backend_pid();"
    try {
      Invoke-PgTool -Tool "psql" -ToolArgs "-h $targetHost -p $targetPort -U $($db.User) -d postgres -c `"$dropSql`"" -Db $db -UseContainer $useContainer -Container $ContainerName | Out-Null
    } catch {
      # Best-effort terminate before DROP DATABASE
    }
    Invoke-PgTool -Tool "psql" -ToolArgs "-h $targetHost -p $targetPort -U $($db.User) -d postgres -v ON_ERROR_STOP=1 -c `"DROP DATABASE IF EXISTS `"$tempDb`";`"" -Db $db -UseContainer $useContainer -Container $ContainerName | Out-Null
    Write-Host "`nDropped temporary database: $tempDb"
  }
}

Write-Host "Restore test PASSED cleanly."
