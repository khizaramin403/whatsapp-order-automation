# Notifications & Live Stream Setup Guide

This guide covers everything needed to run and verify real-time dashboard updates, Web Push notifications, owner emails (new order + daily summary), and customer WhatsApp status notifications built in Phase 5.

## 1. Live SSE Event Stream (`GET /api/v1/events`)

- **How it works:** Mutations in [OrderService](file:///d:/whatsapp-order-automation/apps/api/src/services/order.service.ts) and [botRunner.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/botRunner.ts) publish events (`order.created`, `order.updated`, `payment_proof.received`) to Redis Pub/Sub per hotel (`events:restaurant:<restaurantId>`). Each API instance runs one Redis `psubscribe` listener in [eventHub.ts](file:///d:/whatsapp-order-automation/apps/api/src/events/eventHub.ts) and fans out tenant-filtered, role-shaped events over Server-Sent Events (`X-Accel-Buffering: no`, 25s heartbeats, max 5 concurrent streams per user, `auth_expired` closure when JWT expires).
- **Dashboard client:** [use-live-orders.ts](file:///d:/whatsapp-order-automation/apps/web/src/hooks/use-live-orders.ts) connects directly to `NEXT_PUBLIC_API_URL/api/v1/events` via `@microsoft/fetch-event-source` (sending `Authorization: Bearer ...`, allowed in API CORS), updates TanStack Query with `setQueryData` (no polling), reconnects with exponential backoff up to 30s, refreshes expired tokens automatically, and triggers role-appropriate Sonner toasts, bell items, and Web Audio chimes (with unlock on first pointer/key interaction).
- **Test without frontend:**
  ```powershell
  pnpm --filter @app/api events:watch
  ```
  Then create a simulated WhatsApp order (`pnpm --filter @app/api whatsapp:simulate`) or change an order status in the dashboard to see events stream within seconds.

---

## 2. Environment Variables (SMTP & Web Push VAPID)

All notification secrets stay in `.env` files (never commit `.env`; keep `.env.example` updated):

### `apps/api/.env`
- **Web Push (VAPID):**
  - `VAPID_PUBLIC_KEY` — Base64 URL-safe public key
  - `VAPID_PRIVATE_KEY` — Base64 URL-safe private key (**secret**, redacted in pino logs)
  - `VAPID_SUBJECT` — Contact URI (`mailto:admin@example.com` or `https://...`)
- **Email / SMTP:**
  - `SMTP_HOST` — e.g. `smtp-relay.brevo.com` (or `smtp.gmail.com` for quick testing)
  - `SMTP_PORT` — e.g. `587`
  - `SMTP_USER` — SMTP login user (for Brevo: your SMTP login email from SMTP & API)
  - `SMTP_PASSWORD` — SMTP key or password (**secret**, redacted in pino logs)
  - `MAIL_FROM` — Verified sender address (e.g. `Hotel Orders <orders@yourdomain.com>`)
  - `APP_BASE_URL` — Dashboard origin used inside email buttons (default `http://localhost:3000`)

### `apps/web/.env.local`
- `NEXT_PUBLIC_API_URL=http://localhost:4000` — Direct API URL for SSE stream
- `NEXT_PUBLIC_VAPID_PUBLIC_KEY` — Must match `VAPID_PUBLIC_KEY` in `apps/api/.env`

---

## 3. Generating & Configuring VAPID Keys (Web Push)

Run:
```powershell
pnpm --filter @app/api push:generate-keys
```
Copy `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` into `apps/api/.env`, and copy `NEXT_PUBLIC_VAPID_PUBLIC_KEY` into `apps/web/.env.local`.

### Testing Web Push
1. Ensure Docker (Postgres + Redis), `@app/api`, worker (`pnpm --filter @app/api worker`), and `@app/web` are running.
2. **Note on HTTPS:** Service Workers and Push work on `http://localhost:3000` during local desktop testing. On a phone or remote browser, serve `@app/web` over **HTTPS** (e.g., Cloudflare Tunnel or ngrok) and set `APP_BASE_URL` / `CORS_ORIGIN` accordingly.
3. Log in as **Owner** or **Manager**, open **Settings > Notifications** (or the topbar **Notification Bell**), and click **Enable notifications**. Browser permission is requested only on user click and saved via `POST /api/v1/push/subscribe`.
4. Close or minimize the dashboard tab and place a WhatsApp order or send a payment screenshot:
   - Only opted-in owners and managers receive push payloads (no customer phone or address).
   - Clicking the OS notification opens/focuses `/orders?order=<id>`.
   - Expired (`404`/`410`) push endpoints are deleted automatically.

### iPhone / iOS Note
- Safari on iOS delivers Web Push **only after the user installs the PWA via Share -> "Add to Home Screen"** (highlighted directly in the UI under Settings > Notifications and the Notification Bell).

---

## 4. Testing Owner Emails & Daily Summary

### Preview HTML Templates Locally (No SMTP Required)
```powershell
pnpm --filter @app/api email:preview
```
Writes `new-order-{en,ar,ur-Latn}.html` and `daily-summary-{en,ar,ur-Latn}.html` to `apps/api/storage/email-previews/` (git-ignored) so you can inspect English, Arabic RTL, and Roman Urdu layouts in a browser.

### Send One Real SMTP Test Email
```powershell
pnpm --filter @app/api email:test your-address@example.com
```
Check both Inbox and Spam/Promotions folders. Instant new-order emails use `Settings > Notifications > Notification Email Address` (or fall back to the owner's login email when blank) and include no customer phone or address.

### Running & Verifying the Daily Summary Check
- Controlled by **Settings > Notifications > Daily summary email** (`daily_summary_email` / `notification_settings.daily_summary`).
- When enabled, [email.queue.ts](file:///d:/whatsapp-order-automation/apps/api/src/queues/email.queue.ts) registers a repeatable BullMQ scheduler (`daily-summary-cron-<restaurantId>`) for **23:00 in the hotel's configured timezone** (`restaurants.timezone`), and the worker process ([worker.ts](file:///d:/whatsapp-order-automation/apps/api/src/worker.ts)) syncs schedules on boot.
- Each trigger enqueues an idempotent per-hotel, per-day job (`daily-summary-<restaurantId>-<YYYY-MM-DD>`) so restarts never double-send, and skips sending if the hotel had 0 orders that day.
- To verify template rendering and aggregation without waiting until 23:00:
  - Run `pnpm --filter @app/api email:preview` and open `daily-summary-{en,ar,ur-Latn}.html`.
  - Run the automated daily summary idempotency & zero-order skip tests in [email.test.ts](file:///d:/whatsapp-order-automation/apps/api/src/email/email.test.ts).

---

## 5. Note on "WhatsApp to Owner"
Per Project Plan Section 10.5 ("Optional backup only ... Not the main alert"), owner WhatsApp alerts are intentionally **not** built; owners receive alerts via Live Dashboard (SSE), Web Push, and Email, while WhatsApp outbound messages are sent to **customers** on status/payment updates inside the 24-hour customer service window.
