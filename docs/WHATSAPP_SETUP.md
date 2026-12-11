# WhatsApp Cloud API Setup Guide

Step-by-step guide for connecting a restaurant or hotel WhatsApp number to `@app/api` based on the implemented Phase 4 architecture.

---

## 1. Environment Variables (`apps/api/.env`)

Ensure the following environment variables are set (validated with Zod in `apps/api/src/config/env.ts`; never commit `.env`):

```dotenv
# Webhook & Graph API
WA_APP_SECRET=<Meta App Secret from App Settings -> Basic>
WA_VERIFY_TOKEN=<Random string you enter in the Meta Webhook form>
WA_API_VERSION=v27.0
WA_GRAPH_BASE_URL=https://graph.facebook.com

# 32-byte AES-256-GCM key for encrypting tokens in PostgreSQL (restaurant_whatsapp.access_token_enc)
# Generate with:
# node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
WA_TOKEN_ENC_KEY=<64-hex-char-or-32-byte-base64-key>

# Outbound BullMQ limiter per hotel WhatsApp number
WA_OUTBOUND_RATE_MAX=20
WA_OUTBOUND_RATE_DURATION_MS=1000

# Bot safeguards
BOT_HUMAN_TAKEOVER_HOURS=2
BOT_IDLE_RESET_HOURS=2
BOT_SPAM_MAX_PER_MIN=20
BOT_SPAM_BLOCK_MINUTES=10

# Optional: used by `pnpm --filter @app/api whatsapp:connect`
WA_PHONE_NUMBER_ID=<Meta Phone Number ID>
WA_BUSINESS_ACCOUNT_ID=<Meta WhatsApp Business Account ID (WABA ID)>
WA_ACCESS_TOKEN=<System User permanent token or Meta temporary test token>
# Optional: defaults to seeded demo hotel 00000000-0000-4000-8000-000000000001
WA_RESTAURANT_ID=00000000-0000-4000-8000-000000000001
```

---

## 2. Connect (or Update) a Hotel's WhatsApp Number

Tokens are encrypted at rest using AES-256-GCM before being stored in `restaurant_whatsapp.access_token_enc` and are never logged or returned by any API.

1. Start PostgreSQL and Redis:
   ```powershell
   pnpm db:up
   ```
2. Set `WA_PHONE_NUMBER_ID`, `WA_BUSINESS_ACCOUNT_ID`, `WA_ACCESS_TOKEN` (and `WA_RESTAURANT_ID` if targeting a hotel other than the seeded demo hotel) in `apps/api/.env` or your current shell.
3. Run the connect script:
   ```powershell
   pnpm --filter @app/api whatsapp:connect
   ```

### Replacing an Expired or Rotated Token

Meta temporary test tokens expire after 24 hours. To replace an expired token (or update a System User token):

1. Update `WA_ACCESS_TOKEN` in `apps/api/.env` (or pass it in your shell).
2. Re-run:
   ```powershell
   pnpm --filter @app/api whatsapp:connect
   ```
   The script upserts `restaurant_whatsapp` for `WA_RESTAURANT_ID` with the newly encrypted token.

---

## 3. Configure the Meta Webhook & Subscribed Fields

1. Start the local API and create an HTTPS tunnel to port `4000` (for example via ngrok or Cloudflare Tunnel), or deploy `@app/api` behind HTTPS.
2. In the **Meta App Dashboard → WhatsApp → Configuration → Webhook**:
   - **Callback URL:** `https://<your-domain>/api/v1/webhooks/whatsapp`
   - **Verify token:** exact value of `WA_VERIFY_TOKEN`
   - Click **Verify and Save**. The API handles the `GET /api/v1/webhooks/whatsapp` challenge check using timing-safe comparison.
   - All `POST /api/v1/webhooks/whatsapp` payloads verify the `X-Hub-Signature-256` header against the **raw** request body using `WA_APP_SECRET` (`401` on invalid or missing signature) and route strictly by `value.metadata.phone_number_id`.
3. Under **Webhook fields**, subscribe to:
   - **`messages`** — inbound customer messages (`text`, `interactive`, `image`, `location`, etc.) and delivery `statuses`.
   - **`smb_message_echoes`** *(Coexistence mode only)* — owner replies sent directly from the WhatsApp Business app, which automatically pause the bot (`HUMAN` state for `BOT_HUMAN_TAKEOVER_HOURS`) for that customer.

---

## 4. Run the API & BullMQ Worker

Webhooks persist inbound messages immediately and enqueue BullMQ jobs in Redis (`whatsapp-inbound` and `whatsapp-outbound`); the separate worker process must be running to process bot turns and send replies:

```powershell
# Development (runs web + api + worker together from workspace root):
pnpm dev

# Or run API and worker individually:
pnpm dev:api
pnpm --filter @app/api worker

# Production (after `pnpm --filter @app/api build`):
pnpm --filter @app/api start
pnpm --filter @app/api worker:start
```

---

## 5. Local Testing Without Meta

To send a signed simulated inbound text message to your running local API + worker:

```powershell
pnpm --filter @app/api whatsapp:simulate
```

For real sends on a Meta test number, keep in mind the **24-hour customer service window** rule: send a message (e.g. `"hi"`) from your phone to the Meta test number first before the bot can send free-form replies.
