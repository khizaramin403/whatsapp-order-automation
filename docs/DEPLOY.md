# Production Deployment Guide (Fresh Ubuntu LTS Server)

This guide walks you step by step from a fresh **Ubuntu LTS** server (VPS) to a running HTTPS deployment with Docker Compose, automatic TLS certificates via Caddy, daily encrypted backups, monitoring, safe updates, and rollbacks.

> [!IMPORTANT]
> Never commit `.env.production` or paste real secrets (passwords, JWT keys, WhatsApp secrets, SMTP passwords, VAPID private keys, or database URLs) into Git or chat.

---

## Part 1: Prepare the Fresh Ubuntu LTS Server

Run the commands below in order. Each command includes a one-line explanation.

### 1.1 Log in as `root` and update packages

```bash
# Connect to your new server as root (replace YOUR_SERVER_IP with your VPS public IP)
ssh root@YOUR_SERVER_IP
```

```bash
# Refresh the package list and install pending OS updates
apt-get update && apt-get upgrade -y
```

### 1.2 Create a non-root user (`deploy`) and set up SSH key login

```bash
# Create the non-root user named 'deploy' (enter a strong password when prompted)
adduser deploy
```

```bash
# Grant the 'deploy' user sudo administrator rights
usermod -aG sudo deploy
```

```bash
# Copy root's authorized SSH keys to 'deploy' so you can log in with your SSH key
mkdir -p /home/deploy/.ssh && cp /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
```

```bash
# Lock down permissions so SSH accepts the key file
chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys
```

> [!TIP]
> If `/root/.ssh/authorized_keys` does not exist yet, run `ssh-copy-id deploy@YOUR_SERVER_IP` from your **local computer** instead, then continue.

**Test your new SSH login in a second terminal window before locking SSH:**

```bash
# From your local computer: verify key login as 'deploy' works
ssh deploy@YOUR_SERVER_IP
```

### 1.3 Disable password login and root SSH access

Run these commands inside your `deploy` SSH session:

```bash
# Create an SSH hardening override that disables password and root logins
sudo tee /etc/ssh/sshd_config.d/99-hardening.conf > /dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
EOF
```

```bash
# Verify the SSH configuration syntax has no errors
sudo sshd -t
```

```bash
# Reload the SSH service to apply the hardened settings
sudo systemctl reload ssh
```

### 1.4 Enable the firewall (ports 22, 80, and 443 only)

```bash
# Block all incoming traffic by default while allowing normal outgoing traffic
sudo ufw default deny incoming && sudo ufw default allow outgoing
```

```bash
# Allow SSH (22), HTTP (80 for ACME/redirect), and HTTPS (443)
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
```

```bash
# Turn on the firewall (type 'y' when prompted)
sudo ufw enable
```

```bash
# Confirm only ports 22, 80, and 443 are open
sudo ufw status verbose
```

### 1.5 Enable automatic security updates

```bash
# Install the automatic security update package
sudo apt-get install -y unattended-upgrades
```

```bash
# Enable daily unattended security updates non-interactively
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
```

### 1.6 Install Docker Engine and the Docker Compose plugin

```bash
# Install helper packages required to verify Docker's official repository
sudo apt-get install -y ca-certificates curl gnupg git
```

```bash
# Create the keyring directory and download Docker's official GPG key
sudo install -m 0755 -d /etc/apt/keyrings && curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg && sudo chmod a+r /etc/apt/keyrings/docker.gpg
```

```bash
# Add Docker's official Ubuntu apt repository
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
```

```bash
# Install Docker Engine, CLI, containerd, and the Compose plugin
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

```bash
# Allow the 'deploy' user to run Docker commands without sudo
sudo usermod -aG docker deploy
```

```bash
# Log out and log back in (or refresh group membership) so docker works without sudo
newgrp docker
```

```bash
# Verify Docker and Docker Compose v2+ are installed
docker --version && docker compose version
```

---

## Part 2: Point Your Domain DNS & Clone the Repository

### 2.1 Point your domain's DNS `A` record to the server

At your DNS provider (Cloudflare, Namecheap, Porkbun, etc.):
- Create an **A** record for your subdomain (e.g. `app.yourdomain.com`, host `app`) pointing to `YOUR_SERVER_IP`.
- If using Cloudflare DNS, start with **DNS only (grey cloud)** so Caddy can issue its Let's Encrypt TLS certificate directly on port 80/443.

```bash
# Verify DNS resolves to your server IP before continuing
getent hosts app.yourdomain.com
```

### 2.2 Clone the repository using a read-only GitHub Deploy Key

```bash
# Generate a dedicated SSH deploy key on the server with no passphrase
ssh-keygen -t ed25519 -C "prod-deploy-key" -f ~/.ssh/github_deploy -N ""
```

```bash
# Print the public key to copy into GitHub -> Repository -> Settings -> Deploy keys (keep 'Allow write access' UNCHECKED)
cat ~/.ssh/github_deploy.pub
```

```bash
# Tell SSH to use this deploy key when connecting to github.com
cat <<'EOF' >> ~/.ssh/config
Host github.com
  HostName github.com
  User git
  IdentityFile ~/.ssh/github_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
```

```bash
# Create the application directory owned by 'deploy'
sudo mkdir -p /opt/whatsapp-order-automation && sudo chown deploy:deploy /opt/whatsapp-order-automation
```

```bash
# Clone the repository into /opt/whatsapp-order-automation (replace YOUR_ORG/YOUR_REPO)
git clone git@github.com:YOUR_ORG/YOUR_REPO.git /opt/whatsapp-order-automation
```

```bash
# Enter the project directory
cd /opt/whatsapp-order-automation
```

---

## Part 3: Configure Production Secrets & Launch

### 3.1 Create and validate `.env.production`

```bash
# Copy the production template to .env.production and restrict permissions to owner-only
cp .env.production.example .env.production && chmod 600 .env.production
```

Generate the required secrets before editing `.env.production`:

```bash
# Generate random hex values for POSTGRES_PASSWORD, POSTGRES_APP_PASSWORD, REDIS_PASSWORD, WA_APP_SECRET/WA_VERIFY_TOKEN, JWT_SECRET, and WA_TOKEN_ENC_KEY
openssl rand -hex 24 && openssl rand -hex 24 && openssl rand -hex 24 && openssl rand -hex 32 && openssl rand -hex 32
```

```bash
# Generate Web Push VAPID keys using a temporary Node container (or run locally: pnpm --filter @app/api push:generate-keys)
docker run --rm node:24.11.1-alpine3.21 sh -c "npx --yes web-push generate-vapid-keys"
```

Open `.env.production` (`nano .env.production`) and fill in EVERY field:
- `DOMAIN=app.yourdomain.com`
- `POSTGRES_PASSWORD`, `POSTGRES_APP_PASSWORD`, `DATABASE_URL`, `DATABASE_MIGRATE_URL` (ensure `DATABASE_URL` uses `whatsapp_app` + `POSTGRES_APP_PASSWORD`, and `DATABASE_MIGRATE_URL` uses `postgres` + `POSTGRES_PASSWORD`)
- `REDIS_PASSWORD`, `REDIS_URL`
- `CORS_ORIGIN=https://app.yourdomain.com`, `APP_BASE_URL=https://app.yourdomain.com`, `NEXT_PUBLIC_API_URL=https://app.yourdomain.com`
- `JWT_SECRET`, `WA_APP_SECRET` (from Meta App Settings), `WA_VERIFY_TOKEN`, `WA_TOKEN_ENC_KEY`
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (must match `VAPID_PUBLIC_KEY`), `VAPID_SUBJECT` (`mailto:you@yourdomain.com`)
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`
- Optional: `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`

> [!IMPORTANT]
> `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, and `NEXT_PUBLIC_SENTRY_DSN` are baked into the Next.js bundle when `web` builds. Always finish `.env.production` **before** running `docker compose build`.

```bash
# Validate every required variable, length, and placeholder check before building
bash scripts/prod-check-env.sh .env.production
```

### 3.2 Build, start containers, and run migrations

```bash
# Build all production images and start postgres, redis, api, worker, web, and caddy
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

```bash
# Verify all 6 core services show healthy status
docker compose -f docker-compose.prod.yml --env-file .env.production ps
```

```bash
# Run Prisma migrations once using the migration role (DATABASE_MIGRATE_URL)
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrator pnpm --filter @app/api exec prisma migrate deploy
```

### 3.3 Create the `super_admin` user and first hotel

```bash
# Create the initial super_admin account interactively (password is not saved in bash history)
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm -it migrator node -e '
const crypto = require("crypto");
const readline = require("readline");
const bcrypt = require("bcrypt");
const { Client } = require("pg");
(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => rl.question(q, res));
  const name = (await ask("Super Admin Name: ")).trim();
  const email = (await ask("Super Admin Email: ")).trim().toLowerCase();
  const password = (await ask("Super Admin Password (min 12 chars): ")).trim();
  rl.close();
  if (!name || !email || password.length < 12) {
    console.error("Invalid input (password must be at least 12 characters).");
    process.exit(1);
  }
  const hash = await bcrypt.hash(password, 10);
  const client = new Client({ connectionString: process.env.DATABASE_MIGRATE_URL });
  await client.connect();
  await client.query(
    `INSERT INTO users (id, restaurant_id, name, email, password_hash, role, language, is_active, must_change_password, created_at, updated_at)
     VALUES ($1, NULL, $2, $3, $4, '\''super_admin'\'', '\''en'\'', true, false, NOW(), NOW())`,
    [crypto.randomUUID(), name, email, hash]
  );
  await client.end();
  console.log("Created super_admin:", email);
})().catch((e) => { console.error(e.message); process.exit(1); });
'
```

```bash
# Onboard the first hotel and print its one-time owner temporary password
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrator pnpm --filter @app/api hotel:create -- "Grand Continental Hotel" "Tariq Mehmood" "owner@hotel.com" "Asia/Karachi" "PKR"
```

### 3.4 Open the site and verify

```bash
# Verify HTTPS health and readiness endpoints through Caddy
curl -fsS https://app.yourdomain.com/health && echo "" && curl -fsS https://app.yourdomain.com/ready && echo ""
```

Open `https://app.yourdomain.com` in your browser and sign in with the owner email and temporary password printed by `hotel:create` (you will be prompted to set a permanent password on first login).

---

## Part 4: Updating the Server (`scripts/deploy.sh`) & Rollback (`scripts/rollback.sh`)

### 4.1 Safe zero-guesswork deploy

`scripts/deploy.sh` performs these steps in order:
1. Validates `.env.production` via `scripts/prod-check-env.sh`.
2. Tags the currently running `api`, `worker`, and `web` images as `:previous`.
3. Pulls new commits (`git pull --ff-only`).
4. Rebuilds `api`, `worker`, `web`, and `migrator`.
5. Runs `prisma migrate deploy` as a one-off `migrator` command using `DATABASE_MIGRATE_URL`.
6. Restarts `worker` with a 20-second graceful stop timeout (so BullMQ jobs finish cleanly), then restarts `api`, `web`, and `caddy`.
7. Polls `/ready` (both inside `api` and through `https://$DOMAIN/ready`); if `/ready` fails, it **automatically rolls back** to `:previous` images.

```bash
# Make deploy and rollback scripts executable once after cloning
chmod +x scripts/deploy.sh scripts/rollback.sh scripts/prod-check-env.sh scripts/backup.sh scripts/restore-test.sh
```

```bash
# Deploy the latest code from Git safely
bash scripts/deploy.sh
```

### 4.2 Manual one-command rollback

```bash
# Immediately restore the :previous Docker images for worker, api, and web
bash scripts/rollback.sh
```

> [!WARNING]
> If a failed release ran a backward-incompatible database migration, `scripts/rollback.sh` restores the previous application containers only—verify schema compatibility with `prisma migrate status` or restore the latest backup if needed.

### 4.3 After every deploy (Automatic Smoke Test)

Run the non-destructive post-deploy smoke test ([smoke.ts](file:///d:/whatsapp-order-automation/apps/api/src/scripts/smoke.ts)) after every deployment. It verifies HTTPS/HSTS/security headers, `/health`, `/ready`, HTTP-to-HTTPS redirect, `/login`, `/privacy`, `/terms`, demo/test owner login, tenant order isolation, unauthenticated & wrong-hotel rejection, SSE `: heartbeat`, WhatsApp webhook GET/POST verification & signed fake message handling (`+000555xxxx` / `SMOKE_TEST`), throwaway-account `429` rate limiting, and absence of stack traces—and **refuses** to run on any hotel that is not a demo or test hotel.

1. Set the smoke credentials in your local shell or in **GitHub Repository -> Settings -> Secrets and variables -> Actions**:
   - `SMOKE_OWNER_EMAIL` (demo/test hotel owner email, e.g. `owner@demo-restaurant.local`)
   - `SMOKE_OWNER_PASSWORD` (owner password—never committed to Git)
   - `SMOKE_WA_APP_SECRET` (must match `WA_APP_SECRET` on the server)
   - `SMOKE_WA_VERIFY_TOKEN` (must match `WA_VERIFY_TOKEN` on the server)
   - `SMOKE_WA_PHONE_NUMBER_ID` (dedicated demo/test hotel `phone_number_id`)
   - Optional: `SMOKE_ALLOWED_HOTEL_SLUGS` (defaults to `demo-restaurant,smoke-test`)
2. Run from your computer against production:
   ```bash
   # Verify the live production URL after deploy (exits non-zero if any check prints FAIL)
   pnpm smoke --url https://app.yourdomain.com
   ```
3. Or run via GitHub Actions: open **Actions -> Post-Deploy Smoke Test -> Run workflow**, enter `https://app.yourdomain.com`, and confirm every line prints `PASS`.
4. For local `docker-compose.prod.yml` testing (with `SMOKE_TEST=true` in your local test `.env.production`):
   ```bash
   # Verify local production compose behind Caddy (https://localhost)
   pnpm smoke --local
   ```

---

## Part 5: Daily Backups, Encrypted Off-Site Storage, and Restore Tests

Because PostgreSQL runs inside Docker without exposing port `5432` to the host and enforces Row Level Security on `whatsapp_app`, production backups **must** target the running Postgres container using `DATABASE_MIGRATE_URL` (the table owner role, rewritten from `@postgres:` to `@localhost:` so `scripts/backup.sh` executes `pg_dump` inside the container).

### 5.1 Daily cron schedule (Database + Payment Proofs + Monthly Restore Test)

Create `/opt/whatsapp-order-automation/scripts/run-prod-backup.sh` (or put the helper command directly in cron). Below is an exact `/etc/cron.d/whatsapp-order-backups` file using `scripts/backup.sh` and `scripts/restore-test.sh`:

```bash
# Install the cron schedule for daily 02:00 UTC backups (before 03:00 UTC cleanup) and monthly restore tests
sudo tee /etc/cron.d/whatsapp-order-backups > /dev/null <<'EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

# Daily PostgreSQL backup at 02:00 UTC + encrypted off-site sync
0 2 * * * deploy cd /opt/whatsapp-order-automation && POSTGRES_CONTAINER="$(docker compose -f docker-compose.prod.yml --env-file .env.production ps -q postgres | xargs -r docker inspect --format '{{.Name}}' | sed 's|^/||')" DATABASE_URL="$(grep '^DATABASE_MIGRATE_URL=' .env.production | head -n 1 | cut -d '=' -f 2- | tr -d '\r"'\''' | sed 's/@postgres:/@localhost:/')" bash scripts/backup.sh >> backups/cron.log 2>&1 && rclone sync backups/ encrypted-offsite:whatsapp-order-db/ --exclude "backup.log" --exclude "cron.log" --exclude "*.tmp" >> backups/cron.log 2>&1

# Daily off-site encrypted sync of payment proof files from the Docker volume at 02:20 UTC
20 2 * * * deploy rclone sync /var/lib/docker/volumes/whatsapp-order-automation_payment_proofs/_data/ encrypted-offsite:whatsapp-order-proofs/ >> /opt/whatsapp-order-automation/backups/cron.log 2>&1

# Monthly restore verification on the 1st of every month at 04:00 UTC
0 4 1 * * deploy cd /opt/whatsapp-order-automation && POSTGRES_CONTAINER="$(docker compose -f docker-compose.prod.yml --env-file .env.production ps -q postgres | xargs -r docker inspect --format '{{.Name}}' | sed 's|^/||')" DATABASE_URL="$(grep '^DATABASE_MIGRATE_URL=' .env.production | head -n 1 | cut -d '=' -f 2- | tr -d '\r"'\''' | sed 's/@postgres:/@localhost:/')" bash scripts/restore-test.sh >> backups/cron.log 2>&1
EOF
```

*(Note: verify your Docker volume name with `docker volume ls | grep payment_proofs`—if you cloned into a folder with a different name, replace `whatsapp-order-automation_payment_proofs` above, or run `docker run --rm -v <volume>:/proofs:ro` to inspect it.)*

### 5.2 Encrypted off-site backups (`rclone` + `crypt`)

We use **`rclone` with a `crypt` remote** backed by a free cloud bucket (**Cloudflare R2** 10 GB free or **Backblaze B2** 10 GB free, matching Section 14 and `docs/OPERATIONS.md`) because:
- Every `.dump.gz` and payment proof image is encrypted client-side before leaving the server.
- `rclone sync` updates incrementally without duplicating large temporary encrypted archives on your VPS disk.

```bash
# Install rclone and configure two remotes: 'r2' (your bucket) and 'encrypted-offsite' (crypt wrapper over r2:your-bucket)
sudo apt-get install -y rclone && rclone config
```

### 5.3 Monthly restore test reminder

On the **1st of every month** (automated at `04:00 UTC` above, or run manually anytime):

```bash
# Check the monthly restore test log output (must end with 'Restore test PASSED cleanly.')
tail -n 30 /opt/whatsapp-order-automation/backups/cron.log
```

---

## Part 6: Monitoring

### 6.1 Uptime monitor (`/health`)

1. Sign in to **UptimeRobot** or **Better Stack** (free tier).
2. Create an **HTTPS** monitor pointing to `https://app.yourdomain.com/health` (check interval: every **5 minutes**; expected HTTP status: `200`).
3. Optionally add a second monitor on `https://app.yourdomain.com/ready` to alert if PostgreSQL or Redis disconnects (`503`).

### 6.2 Reading container logs (`docker compose logs`)

```bash
# Follow live logs from all services
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f --tail=100
```

```bash
# Follow only API and worker logs from the last 30 minutes
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f --since=30m api worker
```

```bash
# Filter logs for errors or a specific X-Request-Id correlation ID
docker compose -f docker-compose.prod.yml --env-file .env.production logs --since=2h api worker | grep -E '"level":50|REQUEST_ID_HERE'
```

### 6.3 Sentry alerts

- Backend (`api` and `worker`) errors go to your **Node** Sentry project (`SENTRY_DSN` in `.env.production`).
- Frontend (`web`) errors go to your **Next.js** Sentry project (`NEXT_PUBLIC_SENTRY_DSN` in `.env.production`).
- In **sentry.io -> Alerts -> Create Alert**, set an email/Slack notification rule on new issues (`level:error`). PII (phones, tokens, cookies) is automatically scrubbed before upload.

### 6.4 Checking BullMQ queues (`queues:status`)

```bash
# Print waiting, active, failed, delayed, and completed counts across all 5 BullMQ queues
docker compose -f docker-compose.prod.yml --env-file .env.production exec api node dist/scripts/queuesStatus.js
```

---

## Part 7: What to Do When Something Breaks

| # | Problem | First Command to Run | What to Check Next |
|---|---|---|---|
| 1 | **WhatsApp webhook not arriving** | `docker compose -f docker-compose.prod.yml --env-file .env.production logs --tail=100 caddy api` | Confirm `POST /api/v1/webhooks/whatsapp` hits Caddy (`200` vs `401/403`), `WA_APP_SECRET` / `WA_VERIFY_TOKEN` match Meta App Dashboard, and Meta Webhook is subscribed to `messages`. |
| 2 | **Messages not sent to customers** | `docker compose -f docker-compose.prod.yml --env-file .env.production exec api node dist/scripts/queuesStatus.js` | Check `whatsapp-outbound` `waiting`/`failed` counts, then inspect `logs --tail=100 worker` for `window_closed`, `429`, or Meta API errors. |
| 3 | **Dashboard not updating live (SSE)** | `curl -iN -H "Authorization: Bearer <ACCESS_TOKEN>" https://app.yourdomain.com/api/v1/events` | Confirm `Content-Type: text/event-stream`, `: heartbeat` lines arrive, and `NEXT_PUBLIC_API_URL=https://app.yourdomain.com` was baked into `web` at build time. |
| 4 | **Owner emails landing in spam** | `docker compose -f docker-compose.prod.yml --env-file .env.production exec api node dist/scripts/testEmail.js you@yourdomain.com` | Verify your domain's **SPF**, **DKIM**, and **DMARC** DNS records at your email provider (Brevo/Resend) and ensure `MAIL_FROM` uses your verified domain. |
| 5 | **Disk full** | `df -h && docker system df` | Prune unused old Docker build cache/dangling images (`docker image prune -f && docker builder prune -f --keep-storage=2GB`) and verify `backups/` retention (`14` archives) and log rotation (`10m x 5`). |
| 6 | **HTTPS / certificate problem** | `docker compose -f docker-compose.prod.yml --env-file .env.production logs --tail=100 caddy` | Verify DNS `A` record points directly to `YOUR_SERVER_IP` (disable Cloudflare orange-cloud proxy during initial cert issue) and ports `80`/`443` are open in `ufw` and your cloud firewall. |
| 7 | **Database connection errors** | `curl -i https://app.yourdomain.com/ready && docker compose -f docker-compose.prod.yml --env-file .env.production logs --tail=100 postgres api` | Confirm `postgres` is `healthy`, `DATABASE_URL` (`whatsapp_app`) and `DATABASE_MIGRATE_URL` (`postgres`) passwords match, and check `DB_CONNECTION_LIMIT` (`10`) vs Postgres `max_connections`. |
| 8 | **WhatsApp token expired** | `docker compose -f docker-compose.prod.yml --env-file .env.production logs --tail=150 worker \| grep -i "token invalid or expired"` | Generate a permanent Meta **System User** token in Meta Business Settings and rotate it using `docker compose -f docker-compose.prod.yml --env-file .env.production run --rm -e WA_RESTAURANT_ID=<restaurant-uuid> -e WA_PHONE_NUMBER_ID=<phone-number-id> -e WA_BUSINESS_ACCOUNT_ID=<waba-id> -e WA_ACCESS_TOKEN=<new-token> migrator pnpm --filter @app/api whatsapp:connect` (clear shell history or pass via temporary env). |

---

## Part 8: Cost and Scaling

### 8.1 What runs on the single server

Everything runs in one Docker Compose stack on a single Ubuntu LTS VPS (`docker-compose.prod.yml`):
- `caddy` (128 MB RAM limit): HTTPS + reverse proxy on ports `80`/`443`
- `web` (512 MB RAM limit): Next.js standalone dashboard
- `api` (512 MB RAM limit): Express REST API + SSE hub
- `worker` (512 MB RAM limit): BullMQ workers (WhatsApp inbound/outbound, Web Push, Email, Cleanup)
- `postgres` (512 MB RAM limit): PostgreSQL 16 with RLS (`whatsapp_app` non-owner role)
- `redis` (256 MB RAM limit): BullMQ queues, rate-limit counters, cache, SSE pub/sub

A **2 vCPU / 2–4 GB RAM** Ubuntu VPS comfortably fits these container limits (~2.4 GB combined cap) for early hotels, keeping software/infra costs limited to the VPS + domain (~a few dollars/month; or \$0 on Oracle Cloud Always Free ARM/VM if available).

### 8.2 Signs it is time to upgrade

Upgrade or scale when you consistently observe any of:
- Sustained host **CPU > 75%** or **RAM > 80%** (`docker stats --no-stream`), or swap/OOM restarts.
- `queues:status` showing **`whatsapp-inbound` or `whatsapp-outbound` `waiting` growing steadily** instead of draining in `< 1s`.
- Dashboard API **`p95` latency > 1–2s** or `P2028` connection-pool wait warnings in `api` logs.

### 8.3 First three scaling steps (from `docs/LOAD_TEST.md`)

1. **Connection pooling + short analytics cache (First):** Raise `DB_CONNECTION_LIMIT` (e.g. `20` per API instance when Postgres `max_connections` allows) or place **PgBouncer** in front of Postgres, and add a short Redis TTL cache (`30–60s`) for `/analytics/summary` presets (`today`, `7d`, `30d`).
2. **Horizontal stateless API instances (Second):** Run `2+` `api` replicas behind Caddy (`reverse_proxy api1:4000 api2:4000`)—JWTs, Redis rate limiters (`rate-limit-redis`), and SSE pub/sub (`EventHub`) are already stateless across instances.
3. **PostgreSQL compute or read replica (Third):** All hot queries already run on composite/partial indexes (`docs/DB_PERFORMANCE.md`), so upgrading Postgres CPU/IOPS or routing heavy analytics reads to a read replica scales dashboard throughput linearly.
