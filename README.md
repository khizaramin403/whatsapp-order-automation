# WhatsApp Order Automation

A multi-tenant WhatsApp ordering and operational management platform for restaurants and hotels. Customers browse menus, build carts, choose fulfillment (delivery or dine-in), and place orders through WhatsApp in English, Arabic (RTL), or Roman Urdu, while restaurant staff manage live orders across role-based dashboards (Owner, Manager, Chef, Rider).

---

## Prerequisites (Windows)

Make sure the following tools are installed:
- **Node.js**: v20+ LTS or v24 LTS (`node -v`)
- **pnpm**: v10+ or v12+ (`pnpm -v`)
- **Docker Desktop**: Running with Linux containers (`docker --version`)
- **Git**: (`git --version`)

---

## Getting Started (Step-by-Step for Windows)

### 1. Install Dependencies
Open PowerShell in the project root directory and run:
```powershell
pnpm install
```

### 2. Copy Environment Files
Create local `.env` files from their respective examples:
```powershell
# Root Docker configuration
Copy-Item .env.example .env

# Web dashboard configuration
Copy-Item apps/web/.env.example apps/web/.env.local

# API backend configuration
Copy-Item apps/api/.env.example apps/api/.env
```

### 3. Start Local Databases (PostgreSQL & Redis)
Ensure Docker Desktop is running, then start the containers:
```powershell
pnpm db:up
```
Verify that both containers are healthy:
```powershell
docker compose ps
```
> **Database roles (Row Level Security):** The app connects using `DATABASE_URL` (`whatsapp_app`, a non-owner `NOBYPASSRLS` role) while migrations, seeds, and explicit system jobs use `DATABASE_MIGRATE_URL` (`postgres`, the table owner). Fresh Docker volumes run `docker/postgres/init-roles.sql` automatically; if you created the Docker volume before Step 6.5, apply it once:
> ```powershell
> Get-Content docker/postgres/init-roles.sql | docker exec -i whatsapp_postgres psql -U postgres -d whatsapp_orders
> ```

### 4. Run Initial Database Migrations & Seed
Apply the Prisma migrations to PostgreSQL (uses `DATABASE_MIGRATE_URL`):
```powershell
pnpm --filter @app/api prisma:migrate
```

Seed the database with the demo hotel, staff logins, menu items, and sample orders:
```powershell
pnpm --filter @app/api prisma:seed
```

### 5. Start Development Servers
Run both the Web app and API backend together:
```powershell
pnpm dev
```
Or start them individually in separate PowerShell windows:
- **Web Dashboard**: `pnpm dev:web` (or `cd apps/web && pnpm dev`)
- **API Backend**: `pnpm dev:api` (or `cd apps/api && pnpm dev`)

---

## Development logins

Development accounts created by the seed script (`pnpm --filter @app/api prisma:seed`). All accounts use passwords hashed with bcrypt (cost 10).

| Role | Name | Email | Password | Scope |
|---|---|---|---|---|
| `super_admin` | Super Administrator | `superadmin@demo.local` | `Password123!` | Global (no restaurant) |
| `owner` | Tariq Mahmood | `owner@demo.local` | `Password123!` | Grand Continental Hotel |
| `manager` | Ayesha Khan | `manager@demo.local` | `Password123!` | Grand Continental Hotel |
| `chef` | Bilal Ahmed | `chef@demo.local` | `Password123!` | Grand Continental Hotel |
| `rider` | Usman Ali | `rider@demo.local` | `Password123!` | Grand Continental Hotel |

---

## Application URLs

| Service | URL | Purpose |
|---|---|---|
| **Web Dashboard** | [http://localhost:3000](http://localhost:3000) | Operational frontend (Next.js) |
| **API Backend** | [http://localhost:4000/health](http://localhost:4000/health) | Health check endpoint (Express) |
| **Prisma Studio** | `pnpm --filter @app/api prisma:studio` | Database visual GUI (port 5555) |

---

## Available Scripts

- `pnpm dev` — Run `web`, `api`, and `worker` in parallel with colored prefixes
- `pnpm dev:web` — Run web app alone on port 3000
- `pnpm dev:api` — Run api backend alone on port 4000
- `pnpm build` — Build all workspace packages
- `pnpm lint` — Lint all packages with ESLint
- `pnpm typecheck` — Run TypeScript typecheck across all packages
- `pnpm test` — Run automated test suite
- `pnpm db:up` — Start Docker Postgres and Redis in background
- `pnpm db:down` — Stop Docker Postgres and Redis
- `pnpm --filter @app/api worker` — Start the BullMQ inbound/outbound/push/email/cleanup worker
- `pnpm --filter @app/api hotel:create` — Onboard a new hotel and owner with a one-time temporary password
- `pnpm --filter @app/api demo:create` — Create or reset the realistic `demo-restaurant` hotel (8 categories, 35 items, 60 orders)
- `pnpm --filter @app/api demo:reset-today` — Clear only today's orders on `demo-restaurant` before a live demo
- `pnpm --filter @app/api whatsapp:connect` — Encrypt and store WhatsApp Cloud API credentials in `restaurant_whatsapp`
- `pnpm --filter @app/api whatsapp:simulate` — Send a signed simulated webhook event to the local API
- `pnpm --filter @app/api events:watch` — Watch live SSE order events in the terminal as a seeded user
- `pnpm --filter @app/api push:generate-keys` — Generate a Web Push VAPID key pair
- `pnpm --filter @app/api queues:status` — Inspect waiting/active/failed/delayed/completed BullMQ queue counts
- `pnpm --filter @app/api cleanup:run` — Run automated data & expired payment-proof retention cleanup
- `pnpm smoke --url https://your-domain` — Run the 15-check non-destructive post-deploy smoke test (`--local` for local prod compose)
- `pnpm --filter @app/web pwa:icons` — Regenerate PWA PNG icons from `apps/web/src/config/brand.ts`

## Documentation Index

- **Production Deployment & Rollback:** [docs/DEPLOY.md](docs/DEPLOY.md)
- **Backups & Disaster Recovery:** [docs/OPERATIONS.md](docs/OPERATIONS.md)
- **WhatsApp Cloud API Setup:** [docs/WHATSAPP_SETUP.md](docs/WHATSAPP_SETUP.md)
- **SSE, Web Push & Email Alerts:** [docs/NOTIFICATIONS_SETUP.md](docs/NOTIFICATIONS_SETUP.md)
- **Client Onboarding, Demo Script, FAQ & Limits:** [docs/CLIENT_ONBOARDING.md](docs/CLIENT_ONBOARDING.md), [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md), [docs/CLIENT_FAQ.md](docs/CLIENT_FAQ.md), [docs/KNOWN_LIMITS.md](docs/KNOWN_LIMITS.md)
- **Security, RLS & Performance Audits:** [docs/SECURITY_CHECKLIST.md](docs/SECURITY_CHECKLIST.md), [docs/RLS_DESIGN.md](docs/RLS_DESIGN.md), [docs/DB_PERFORMANCE.md](docs/DB_PERFORMANCE.md), [docs/LOAD_TEST.md](docs/LOAD_TEST.md)

---

## Connecting WhatsApp Cloud API (Demo Hotel)

1. Generate a 32-byte encryption key and set `WA_TOKEN_ENC_KEY` in `apps/api/.env`:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Set `WA_PHONE_NUMBER_ID`, `WA_BUSINESS_ACCOUNT_ID`, and `WA_ACCESS_TOKEN` in `apps/api/.env` (or pass them in the shell environment), then run:
   ```powershell
   pnpm --filter @app/api whatsapp:connect
   ```
   The script encrypts `WA_ACCESS_TOKEN` with AES-256-GCM and stores it in `restaurant_whatsapp.access_token_enc` for the seeded demo hotel (override target hotel with `WA_RESTAURANT_ID` if needed). Re-run the same command anytime to rotate an expired or revoked token.

---

## Web Push & PWA Testing (Desktop & Phone)

1. Generate a VAPID key pair:
   ```powershell
   pnpm --filter @app/api push:generate-keys
   ```
2. Copy the printed values into `apps/api/.env` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) and `apps/web/.env.local` (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`).
3. Start Docker (`pnpm db:up`), then start the web app, API, and BullMQ worker (`pnpm dev`).
4. **Testing on localhost (Desktop Chrome/Edge):**
   - Open `http://localhost:3000`, sign in as `owner@demo.local` (or `manager@demo.local`), open **Settings > Notifications** (or the topbar bell menu), and click **Enable notifications**.
   - Close the dashboard tab and place a test order via WhatsApp (`whatsapp:simulate` or your phone) — a push notification appears and clicking it opens `/orders?order=<id>`.
5. **Testing on a phone through an HTTPS tunnel:**
   - Web Push and Service Workers require **HTTPS** (only `localhost` is exempt).
   - Start an HTTPS tunnel pointing to the Next.js frontend on port `3000` (e.g., `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`).
   - Update `CORS_ORIGIN` in `apps/api/.env` to match your HTTPS tunnel URL if using direct API requests, or access the dashboard through the tunnel URL (API requests under `/api/*` are proxied via Next.js).
   - **Android Chrome:** Open the HTTPS tunnel URL, sign in, tap **Enable notifications**, and install the app from Chrome's **Install app** prompt.
   - **iPhone (Safari, iOS 16.4+):** Push works only after tapping **Share → Add to Home Screen**, then opening the installed app from the Home Screen and tapping **Enable notifications**.
