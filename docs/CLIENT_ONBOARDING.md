# Real Client Onboarding Checklist (Step-by-Step)

Follow this checklist in order whenever you onboard a new hotel or restaurant.

---

## Step 1: Collect Information from the Client

Gather everything below before creating the hotel account:

- [ ] **Hotel / Restaurant Name:** Exact display name shown in the dashboard, emails, and WhatsApp bot greetings.
- [ ] **Logo (optional):** Clean square image or brand mark note (note: the dashboard currently uses the platform brand mark in `src/config/brand.ts`).
- [ ] **Languages Used:** Confirm which of the 3 supported languages the hotel and its customers use (**English**, **Arabic**, **Roman Urdu**), and choose the hotel's `default_language` (`en`, `ar`, or `ur-Latn`).
- [ ] **Menu & Prices:** Categories, item names, short descriptions, PKR prices (or local currency), availability, and common customer spelling aliases (e.g., `"zinger"`, `"biryani"`, `"karai"`, Arabic/Roman Urdu spellings).
- [ ] **Opening Hours & Timezone:** Opening and closing time for every day of the week (e.g., `Asia/Karachi`, Friday Jummah break/shift if any).
- [ ] **Delivery Area, Fee & Minimum Order:** Delivery neighborhoods/radius text, delivery charge (e.g. `Rs 150`), minimum order amount (e.g. `Rs 500`), and whether dine-in orders are accepted.
- [ ] **Online Payment Details:** Bank IBAN / JazzCash / Easypaisa account title & number + payment instructions shown to customers who choose **Online Payment**.
- [ ] **WhatsApp Number Path:** Decide between a **new dedicated number** or **Coexistence** (see Step 2).
- [ ] **Staff Users:**
  - **Owner email & name** (receives instant order/daily summary emails if enabled, accesses `/analytics`, `/team`, `/settings`)
  - **Manager(s)** (optional; `/orders`, `/menu`)
  - **Chef(s)** (name & email for `/kitchen` tablet/phone)
  - **Rider(s)** (name & email for `/delivery` phone)

---

## Step 2: Decide the WhatsApp Number Path & Meta Account

Explain the two options from Section 12.1 clearly before connecting:

- **Option A — New Dedicated Number (Cleanest):**
  - Uses a fresh SIM not registered on normal WhatsApp or WhatsApp Business.
  - Runs 100% on the WhatsApp Cloud API; staff handle all orders from the web dashboard.
- **Option B — Existing WhatsApp Business App Number (Coexistence):**
  - Lets the owner keep using the **WhatsApp Business mobile app** (plus WhatsApp Web or Mac) to reply personally while the bot handles automated orders on the same number.
  - **Important limits to tell the client upfront:**
    - **WhatsApp Desktop for Windows is not supported** in Coexistence mode.
    - Previously **linked devices are logged out** during Coexistence onboarding and must be re-linked (Web/Mac only).
    - Coexistence availability depends on the client's country and Meta account eligibility.
    - Subscribe the webhook to **`smb_message_echoes`** (in addition to `messages`) so owner replies from the Business app automatically pause the bot (`HUMAN` state for 2 hours).

### Meta Business Account & Billing
- The client connects their **own Meta Business account** (and completes Meta Business verification with their business documents).
- **The client pays Meta directly** on their own Meta billing card for any paid WhatsApp Cloud API conversations/messages (customer inbound messages are free; Meta includes 1,000 free 24-hour service conversations per number per month as of late 2026—verify current Meta pricing).

---

## Step 3: Create the Hotel Account (`hotel:create`)

Run on the production server inside the `migrator` container (using `DATABASE_MIGRATE_URL`):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm migrator \
  pnpm --filter @app/api hotel:create -- "<Hotel Name>" "<Owner Name>" "<owner@hotel.com>" "Asia/Karachi" "PKR"
```

- Save the printed **Restaurant ID** (`<restaurant-uuid>`) and the one-time **Temporary Password**.
- Log in to the dashboard as the owner (forced password change on first login), or hand the temporary password securely to the owner so they set their own permanent password on first sign-in.

---

## Step 4: Enter Settings, Team, Menu & Aliases

Log in as the hotel owner (or assist the owner over a screen-share):

1. **Settings (`/settings`):**
   - Verify **Hotel Info** (name, timezone, currency, default language, daily opening hours, delivery area, delivery fee, minimum order).
   - Enter **Payments** (`payment_account` and `payment_instructions`).
   - Optionally customize **Bot Texts** (custom welcome & payment messages in `en`, `ar`, `ur-Latn`).
   - Configure **Notifications** (notification email address, instant new-order email, daily summary at 23:00, browser push, sound toggle).
2. **Menu (`/menu`):**
   - Create categories in display order.
   - Add menu items with prices, **English / Arabic / Roman Urdu** names & descriptions, and **aliases** for common misspellings and shortcuts customers type (e.g. `karai`, `baryani`, `zinger`).
3. **Team (`/team`):**
   - Create **Manager**, **Chef**, and **Rider** accounts and share their one-time temporary passwords securely.

---

## Step 5: Connect the WhatsApp Number (`whatsapp:connect`)

In Meta Business Settings, create a permanent **System User** token with `whatsapp_business_messaging` and `whatsapp_business_management` permissions (never use a 24-hour temporary test token in production).

Run on the production server:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm \
  -e WA_RESTAURANT_ID="<restaurant-uuid>" \
  -e WA_PHONE_NUMBER_ID="<meta-phone-number-id>" \
  -e WA_BUSINESS_ACCOUNT_ID="<meta-waba-id>" \
  -e WA_ACCESS_TOKEN="<permanent-system-user-token>" \
  migrator pnpm --filter @app/api whatsapp:connect
```

Confirm the Meta webhook (`https://<your-domain>/api/v1/webhooks/whatsapp`) is subscribed to `messages` (and `smb_message_echoes` if using Coexistence).

---

## Step 6: Run a Live Test Order with the Owner Present

1. Have the owner open `/orders` (and enable **Sound** + **Browser Push** notifications) and open `/kitchen` & `/delivery` on a second tab or phone.
2. Place **one real test order** from your phone or the owner's phone on the connected WhatsApp number:
   - Choose language -> browse/type items -> choose Delivery -> enter test address -> place a COD order (and optionally test an Online payment screenshot).
3. Confirm the order appears live in 2–3 seconds, walk through **Accept -> Preparing -> Ready -> Out for delivery -> Delivered**, and verify the customer phone receives the WhatsApp status messages.
4. Confirm the owner receives the new-order email (check Inbox and Spam).

---

## Step 7: 15-Minute Owner Training Script & Handover

- **Minutes 0–4 (Live Board `/orders`):** How new orders chime, how the **New** badge updates, opening the order sheet, verifying online payment screenshots **in the bank/wallet app first** (screenshot is only a visual hint), and clicking **Accept** or **Reject**.
- **Minutes 4–7 (Kitchen & Delivery):** Show `/kitchen` (`ACCEPTED -> PREPARING -> READY`, no customer phone/address shown) and `/delivery` (`READY -> OUT_FOR_DELIVERY -> DELIVERED`, cash-to-collect shown on COD only).
- **Minutes 7–11 (Menu & Hours):** Toggling an out-of-stock item off immediately, adding a new dish/alias, and updating opening hours or delivery fee in `/settings`.
- **Minutes 11–13 (Analytics & Languages):** Show `/analytics` (`Today / 7d / 30d`), and switching the topbar language between **EN**, **Roman Urdu**, and **العربية** (RTL).
- **Minutes 13–15 (Handover):** Confirm staff passwords are changed, remind them how `menu`/`cancel`/`agent` work for customers (2-hour human takeover pause), and share your support contact email.

---

## Step 8: First-Week Follow-Up Checklist

- [ ] **Daily (Days 1–7):** Check API/worker logs (`docker compose -f docker-compose.prod.yml --env-file .env.production logs --since=24h api worker | grep -E '"level":50|error'`) and queue counts (`node dist/scripts/queuesStatus.js`).
- [ ] **Daily (Days 1–7):** Check Sentry for any new issues or `window_closed` / token warnings.
- [ ] **Day 3 & Day 7:** Ask the owner which dish names or Roman Urdu/Arabic spellings customers typed that the bot missed, and add those words to **aliases** in `/menu`.
- [ ] **Day 7:** Confirm daily summary emails are arriving, backups are running cleanly, and ask the owner for feedback on speed, kitchen flow, and rider usability.
