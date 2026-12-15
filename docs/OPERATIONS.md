# Operations Guide: Database Backups, Restores, and Disaster Recovery

This document covers daily PostgreSQL backups, restore verification, off-machine encrypted storage, payment proof file backups, and step-by-step recovery if a database is lost.

---

## 1. Automated Backups (`pg_dump` Custom Format)

Backups are stored locally in the git-ignored `backups/` directory as gzipped PostgreSQL custom-format archives (`<database>_YYYYMMDD_HHMMSS.dump.gz`), retaining the newest **14** backups by default (`BACKUP_KEEP_COUNT=14`) and writing a timestamped status line to `backups/backup.log` without ever printing passwords or raw `DATABASE_URL` strings.

- **Local Docker setup:** When `DATABASE_URL` points to `localhost` or `127.0.0.1` and the `whatsapp_postgres` container is running, the scripts execute `pg_dump -Fc --no-owner --no-acl` inside `whatsapp_postgres`.
- **Direct / server setup:** When targeting a remote PostgreSQL host (or when `whatsapp_postgres` is not used), the scripts run `pg_dump` directly with `PGPASSWORD` passed only in process memory.

### Run a Backup Manually

**Windows (PowerShell):**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/backup.ps1
```

Optional overrides:

```powershell
# Keep 30 backups instead of 14
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/backup.ps1 -KeepCount 30

# Target a specific DATABASE_URL without printing it
$env:DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/whatsapp_orders?schema=public"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/backup.ps1
```

**Linux / macOS (Bash):**

```bash
chmod +x scripts/backup.sh scripts/restore-test.sh
./scripts/backup.sh
# Optional custom retention count:
BACKUP_KEEP_COUNT=30 ./scripts/backup.sh
```

> [!CAUTION]
> Never commit files in `backups/`, `.dump`, `.dump.gz`, or `.env` files. Only `.env.example` belongs in Git.

---

## 2. How to Test a Restore (Safe Verification)

The restore-test scripts pick the newest archive in `backups/`, create a fresh temporary database (`restore_test_<timestamp>_<id>`), restore the backup with `pg_restore`, print table row counts and the latest order timestamp, and **always drop the temporary database** afterward. The live database is never modified.

**Windows (PowerShell):**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/restore-test.ps1
```

**Linux / macOS (Bash):**

```bash
./scripts/restore-test.sh
# Or test a specific backup file:
./scripts/restore-test.sh backups/whatsapp_orders_20261215_175921.dump.gz
```

### Restore Verification Schedule

Run a restore test **at least monthly** (for example on the 1st of every month) and immediately after any major Prisma migration or hosting change. Verify that:

1. Row counts (`restaurants`, `users`, `customers`, `orders`, `payment_proofs`) look sensible.
2. `latest_order_at` matches recent activity.
3. The script finishes with `Dropped temporary database: ...` and `Restore test PASSED cleanly.`.

---

## 3. How to Perform a Full Restore (Manual)

Use this procedure when restoring into a target database (for example, after creating a clean database):

**Windows (Docker Postgres `whatsapp_postgres`):**

```powershell
$TargetDb = "whatsapp_orders"
$BackupGz = "backups\whatsapp_orders_20261215_175921.dump.gz"

# 1. Decompress to a temporary .dump file
$TempDump = "backups\restore_tmp.dump"
$in = [System.IO.File]::OpenRead($BackupGz)
$out = [System.IO.File]::Create($TempDump)
$gz = New-Object System.IO.Compression.GZipStream($in, [System.IO.Compression.CompressionMode]::Decompress)
$gz.CopyTo($out)
$gz.Dispose(); $out.Dispose(); $in.Dispose()

# 2. Restore cleanly into the target database (after creating an empty DB)
cmd /c "docker exec -i whatsapp_postgres pg_restore -U postgres -d $TargetDb --no-owner --no-acl --clean --if-exists < $TempDump"
Remove-Item $TempDump -Force
```

**Linux / Server (`pg_restore`):**

```bash
# With local Docker container:
gzip -dc backups/whatsapp_orders_YYYYMMDD_HHMMSS.dump.gz | \
  docker exec -i whatsapp_postgres pg_restore -U postgres -d whatsapp_orders --no-owner --no-acl --clean --if-exists

# Or directly against a remote Postgres host (set PGPASSWORD in env):
gzip -dc backups/whatsapp_orders_YYYYMMDD_HHMMSS.dump.gz | \
  pg_restore -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" --no-owner --no-acl --clean --if-exists
```

---

## 4. Scheduling Daily Backups

Schedule daily backups during a quiet hour (for example **02:00 AM local time**, before the **03:00 UTC** retention cleanup job in `apps/api/src/queues/cleanup.queue.ts`).

### Option A: Windows Task Scheduler (Local Development / Single-Host Windows)

Create a daily scheduled task via PowerShell (run once from the repo root):

```powershell
$RepoRoot = "D:\whatsapp-order-automation"
$Action = New-ScheduledTaskAction `
  -Execute "powershell.exe" `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$RepoRoot\scripts\backup.ps1`"" `
  -WorkingDirectory $RepoRoot
$Trigger = New-ScheduledTaskTrigger -Daily -At "02:00"
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask `
  -TaskName "WhatsappOrderAutomation-DailyBackup" `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Daily pg_dump custom backup for PostgreSQL"
```

Or via GUI (**Task Scheduler** -> **Create Basic Task**):
- **Trigger:** Daily at `02:00`
- **Action:** Start a program -> Program: `powershell.exe`
- **Arguments:** `-NoProfile -ExecutionPolicy Bypass -File "D:\whatsapp-order-automation\scripts\backup.ps1"`
- **Start in:** `D:\whatsapp-order-automation`

### Option B: Linux `cron` (Production VM / Server)

Edit the server crontab (`crontab -e`) and add:

```cron
# Daily PostgreSQL backup at 02:00 UTC (appends script output to backups/cron.log)
0 2 * * * cd /opt/whatsapp-order-automation && DATABASE_URL="postgresql://..." /usr/bin/env bash scripts/backup.sh >> backups/cron.log 2>&1

# Monthly automated restore verification on the 1st of every month at 04:00 UTC
0 4 1 * * cd /opt/whatsapp-order-automation && DATABASE_URL="postgresql://..." /usr/bin/env bash scripts/restore-test.sh >> backups/cron.log 2>&1
```

Better yet, put `DATABASE_URL` in `/opt/whatsapp-order-automation/apps/api/.env` with `chmod 600` instead of embedding credentials in the crontab line, and let `backup.sh` / `restore-test.sh` load it automatically.

---

## 5. Off-Machine Encrypted Backup Storage (Free Options)

Local backups on the same disk do not protect against hardware loss, accidental deletion, or ransomware. Copy `backups/` off the machine after each daily run using a **separate free cloud account** with **client-side encryption** before upload:

- **Recommended free options (Plan Section 14):**
  - **Cloudflare R2** (10 GB/month free tier, zero egress fees) or **Backblaze B2** (10 GB free tier), in a separate account from your main application bucket.
  - Or a separate **Google Drive** / **OneDrive** account strictly for encrypted archives.
- **Encrypt before uploading (never upload unencrypted DB dumps):**
  - Using **rclone** with a `crypt` remote configured against your R2/B2/Google Drive account:
    ```bash
    rclone sync backups/ encrypted-offsite-remote:whatsapp-order-db/ --exclude "backup.log" --exclude "*.tmp"
    ```
  - Or encrypt individual archives with **GPG** (`gpg --symmetric --cipher-algo AES256 backups/<file>.dump.gz`) or **7-Zip** (`7z a -p -mhe=on <file>.7z backups/<file>.dump.gz`) using a strong passphrase stored in your password manager (never in Git).

---

## 6. Backing Up Payment Proof Images (Files, Not Database Rows)

> [!IMPORTANT]
> Payment proof screenshots are **files stored outside PostgreSQL**. PostgreSQL only stores metadata (`payment_proofs.storage_key`, `status`, `expired_at`). Restoring the database alone will leave proof images missing unless you back up the storage directory/bucket as well.

- **Local development:** Files live in `apps/api/storage/payment-proofs/<restaurant_id>/`. Back up this folder alongside `backups/`:
  - Sync incrementally using `rclone sync apps/api/storage/payment-proofs/ encrypted-offsite-remote:whatsapp-order-proofs/` or include it in your encrypted off-site archive.
- **Production (Cloudflare R2 / Supabase Storage free tier):**
  - Keep buckets **private**.
  - Mirror new objects regularly to a second free bucket/account with `rclone sync` (or store encrypted snapshots), matching your retention policy (`PAYMENT_PROOF_RETENTION_DAYS=180` deletes expired images automatically via the Step 6.3 cleanup job).

---

## 7. Step-by-Step Recovery If the Database Is Lost

1. **Stop writes and workers immediately:**
   Stop the API and BullMQ worker (`apps/api` server and worker process) so incoming WhatsApp webhooks or dashboard actions do not write partial state. Keep the bot/app offline briefly until recovery completes.
2. **Verify your target PostgreSQL instance is up:**
   - **Local Docker:** `docker compose up -d postgres` and wait for `whatsapp_postgres` to report `healthy`.
   - **Managed / VM Postgres:** Provision a fresh PostgreSQL 16 database and verify network/credentials work.
3. **Locate and verify the newest healthy backup:**
   - If the local `backups/` disk was also lost, download and decrypt the newest `.dump.gz` archive from your encrypted off-site storage (`rclone copy ...`) and place it in `backups/`.
   - Optionally inspect or verify first with `./scripts/restore-test.sh backups/<chosen>.dump.gz`.
4. **Create a clean target database:**
   If the old database is corrupted, rename or drop it after confirming no useful unbacked data remains, then create a fresh database:
   ```sql
   CREATE DATABASE whatsapp_orders;
   ```
5. **Restore the database from the backup archive:**
   Run `pg_restore` (Section 3 above) into `whatsapp_orders`. Confirm exit code `0` with no table/data errors.
6. **Verify schema & data integrity:**
   Run sanity queries (`SELECT COUNT(*) FROM orders;`, `SELECT MAX(created_at) FROM orders;`, `SELECT id, slug, is_active FROM restaurants;`) and run `pnpm --filter @app/api exec prisma migrate status` to confirm all migrations match the current codebase (apply `prisma migrate deploy` only if newer migrations were added after the backup).
7. **Restore payment proof files (if disk/bucket was also lost):**
   Sync `payment-proofs/` back from off-site storage into `apps/api/storage/payment-proofs/` (or the configured R2/Supabase Storage bucket) so non-expired `payment_proofs.storage_key` records resolve cleanly.
8. **Start the API, worker, and web app and smoke-test:**
   Restart `apps/api`, the BullMQ worker, Redis, and `apps/web`, log in to the dashboard, check `/orders` and a recent active payment proof image, and verify Meta webhook delivery resumes cleanly.

---

## 8. Complete Scripts Reference

### Root Workspace (`package.json` & `scripts/`)

| Script / Command | Purpose | Usage |
|---|---|---|
| `pnpm dev` | Run web, API, and BullMQ worker concurrently for local dev | `pnpm dev` |
| `pnpm dev:web` / `dev:api` / `dev:worker` | Run a single process in watch mode | `pnpm dev:api` |
| `pnpm db:up` / `pnpm db:down` | Start or stop Docker PostgreSQL & Redis | `pnpm db:up` |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` | Workspace-wide ESLint + RTL check, TypeScript check, tests, and production builds | `pnpm build` |
| `pnpm load:test` | Full Step 6.8 load suite (2m webhook @ 200/min + 2m dashboard @ 100 users) against `whatsapp_orders_load` only | `pnpm load:test` |
| `pnpm load:webhook` / `pnpm load:dashboard` | Run individual load scenarios against an already-running `whatsapp_orders_load` API/worker (`DATABASE_URL` pointing to `whatsapp_orders_load`) | `$env:DATABASE_URL="postgresql://postgres:postgres@localhost:5432/whatsapp_orders_load"; pnpm load:dashboard` |
| `scripts/backup.ps1` / `scripts/backup.sh` | Compressed `pg_dump -Fc` backup to `backups/` keeping 14 newest archives | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/backup.ps1` |
| `scripts/restore-test.ps1` / `scripts/restore-test.sh` | Restore newest backup into a temporary DB, print sanity counts, and drop it | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/restore-test.ps1` |

### Backend (`apps/api/package.json` — run via `pnpm --filter @app/api <script>`)

| Script | Purpose | Usage |
|---|---|---|
| `dev` / `worker` | Watch-mode Express API and BullMQ workers (`tsx watch`) | `pnpm --filter @app/api dev` |
| `start` / `worker:start` | Run compiled production JS (`dist/index.js`, `dist/worker.js`) | `pnpm --filter @app/api start` |
| `build` / `typecheck` / `lint` / `test` | Compile TypeScript, typecheck, ESLint, and run Vitest suite | `pnpm --filter @app/api test` |
| `prisma:migrate` / `prisma:generate` / `prisma:seed` / `prisma:studio` | Manage PostgreSQL schema migrations, Prisma client, seed demo data, and Studio | `pnpm --filter @app/api prisma:migrate` |
| `hotel:create` | Onboard a new hotel + owner with one-time temporary password | `pnpm --filter @app/api hotel:create -- "<Hotel>" "<Owner>" "<email>"` |
| `whatsapp:connect` | Encrypt and store/rotate hotel WhatsApp `phone_number_id`, `waba_id`, and token | Read `WA_*` env vars, then `pnpm --filter @app/api whatsapp:connect <hotel-id>` |
| `whatsapp:simulate` | Send a signed fake WhatsApp webhook POST locally for testing | `pnpm --filter @app/api whatsapp:simulate -- +923001234567 "menu"` |
| `events:watch` | Stream live SSE events for a hotel user in terminal | `pnpm --filter @app/api events:watch` |
| `push:generate-keys` | Generate Web Push VAPID key pair for `.env` | `pnpm --filter @app/api push:generate-keys` |
| `email:preview` / `email:test` | Render email previews or send a test email using current SMTP `.env` | `pnpm --filter @app/api email:test` |
| `cleanup:run` | Run data & payment-proof retention cleanup (`CLEANUP_DRY_RUN=true` for dry run) | `pnpm --filter @app/api cleanup:run` |
| `queues:status` | Print `waiting`, `active`, `failed`, `delayed`, and `completed` counts for all 5 queues | `pnpm --filter @app/api queues:status` |
| `sentry:test` | Send a scrubbed test error to configured `SENTRY_DSN` | `pnpm --filter @app/api sentry:test` |
| `db:seed-load` | Seed 50 hotels / 1M orders into local `whatsapp_orders_load` only | `$env:DATABASE_URL="postgresql://postgres:postgres@localhost:5432/whatsapp_orders_load"; pnpm --filter @app/api db:seed-load` |
| `db:explain` | Run `EXPLAIN (ANALYZE, BUFFERS)` on hot queries | `pnpm --filter @app/api db:explain` |

### Frontend (`apps/web/package.json` — run via `pnpm --filter @app/web <script>`)

| Script | Purpose | Usage |
|---|---|---|
| `dev` / `build` / `start` | Next.js dev server, production build, and start server | `pnpm --filter @app/web build` |
| `typecheck` / `lint` / `check:rtl` | TypeScript check, ESLint + Tailwind logical-class RTL check | `pnpm --filter @app/web lint` |
| `pwa:icons` | Generate 192px/512px/maskable PWA app icons | `pnpm --filter @app/web pwa:icons` |

