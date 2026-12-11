# PHASE 5: Integration and alerts (steps 5.0 to 5.7)

Plan references: Section 10.5 (Owner alerts: dashboard, push and email), Section 7.10 (feedback states), Section 12 (status messages to customers), Section 4.1 (data flow), Section 13 Phase 5, DECISIONS.md, PERFORMANCE.md.

Goal of the phase (plan): a WhatsApp order reaches the dashboard in 2 to 3 seconds, the owner gets an email and a push notification, and a status change reaches the customer on WhatsApp.

How to use:
- Start a NEW conversation for Phase 5. Paste one step at a time (only the text inside the ``` box). After each step do the CHECK, then send the progress line (end of this file) and push to GitHub.
- Docker Desktop must be running, plus the API, the worker and the web app (`pnpm dev`). For WhatsApp tests also run the tunnel (see Phase 4, Step 4.0).
- Never paste secrets (SMTP password, VAPID private key) in the agent chat. They go only into `apps/api/.env`.
- The 8 steps: 5.0 your email account, 5.1 live events on the server, 5.2 live dashboard, 5.3 push notifications and installable app, 5.4 owner emails, 5.5 status messages to customers, 5.6 kitchen and rider live plus settings wiring, 5.7 tests, live test and review.

---

## Step 5.0: Your email account (manual, no agent)

The owner emails need a way to send mail. Pick ONE for development:
- **Brevo** (free tier, SMTP): create an account, verify your sender email address, then in Brevo open "SMTP & API" and create an SMTP key. You get a host, a port, a login and the key.
- **Gmail with an app password** (only for quick testing): turn on 2-step verification, then create an "App password" in your Google account. Use smtp.gmail.com, port 587.
- **Resend** also works, but it usually needs a verified domain before it can send to other people.

Free limits change, so check the provider's current limits. For real customers later you should send from your own domain with SPF and DKIM set up (that is a Phase 7 task).

Write down: SMTP host, port, user, password or key, and the "from" address. Put them in `apps/api/.env` after Step 5.4 adds the variable names to `.env.example`.

---

## Step 5.1: Live events on the server (SSE)  [Section 10.5, 10.2, 4.1]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 4.1, Section 10.2, Section 10.5 and Section 10.6 of docs/PROJECT_PLAN_v1.1.txt. Read how createOrder, the order status endpoints, the payment endpoint and the payment-proof handling work in apps/api.

STEP 5.1 ONLY: the live event stream on the server in apps/api. No frontend changes in this step.

Do exactly this:
1. An event publisher module: when something happens, publish a small JSON event to Redis pub/sub on a channel per hotel (restaurant). Events: order.created, order.updated (any status or payment status change), payment_proof.received. Each event carries the order id, the event type, the new status and a timestamp, and enough data for the dashboard to update without an extra request. Call the publisher from: createOrder (used by the bot), the status endpoint, the payment endpoint, and the bot's payment screenshot handling. Publishing must never break the original action (errors are logged only).
2. GET /api/v1/events: a Server-Sent Events endpoint. Authentication with the normal Bearer access token (the browser's EventSource cannot send headers, so the web app will use a fetch-based stream; this is why we do not use cookies here). Correct SSE headers, no compression and no buffering on this route (including X-Accel-Buffering: no), a heartbeat comment every 25 seconds, and clean up when the client disconnects.
3. Tenant and role rules: a user only receives events of their own hotel (restaurantId from the token). The event data is shaped by role with the SAME role-shaping function used by the orders API (chef: no phone, no address, no payment info; rider: only delivery-relevant data and no payment proof). Chef receives only events about orders relevant to the kitchen, rider only events relevant to delivery.
4. When the access token expires while a stream is open, the server sends a final event "auth_expired" and closes the stream so the client can refresh and reconnect. Limit concurrent streams per user (for example 5).
5. One Redis subscriber per API process, fanning out in memory to the connected clients of each hotel, so several API instances can run (the server stays stateless, Section 10.6).
6. Apply sensible rate limits for connecting to the stream.
7. A development script (pnpm --filter @app/api events:watch) that logs in as a seeded user and prints events, to test without the frontend.
8. Tests (Vitest + Supertest): events reach only the right hotel (two hotels), role shaping for chef and rider, unauthenticated rejected, expired token closes the stream, heartbeat sent, publishing failure does not break order creation.
9. Run lint, typecheck and tests.

Stop after this step. Report what you built and how to test it.
```
CHECK: tests pass. Run `events:watch` as the owner, then create a test order with the WhatsApp simulate script or change an order status: the event prints within a second or two.

---

## Step 5.2: Live dashboard  [Section 10.5, 7.10, 9.3]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 7.10 (in DESIGN.md), Section 9.3 and Section 10.5 of docs/PROJECT_PLAN_v1.1.txt. Look at docs/design/design-page-10.png and design-page-12.png.

STEP 5.2 ONLY: connect the dashboard to the live event stream in apps/web. Do not change the visual design.

Do exactly this:
1. A hook useLiveOrders (src/hooks) that opens the event stream with a fetch-based SSE client (for example @microsoft/fetch-event-source) sending the Bearer access token from the Zustand auth store. It starts after login and stops on logout. On "auth_expired" or a 401 it refreshes the token through the existing refresh logic and reconnects. If connecting through the Next.js /api rewrite buffers or breaks the stream, connect directly to NEXT_PUBLIC_API_URL for this one endpoint (the API must then allow the Authorization header in CORS) and tell me.
2. On each event update the TanStack Query cache with setQueryData (upsert the single order in the right list, move it between columns), never refetch the whole list (PERFORMANCE.md). After a reconnect, invalidate the orders queries once to catch anything missed.
3. When an order.created event arrives for an owner or manager: a Sonner toast (with the order number and a button to open it), the chime if soundOn is true, the card appears at the top of New, and the sidebar new-order badge shows the real count of pending orders (computed from the cache, not a counter). Browsers block audio until the user interacts once: handle this gracefully (unlock audio on the first click or key press, and if still blocked show a small hint instead of failing silently).
4. The topbar Live dot: green when connected, amber with the word "Reconnecting" while reconnecting with exponential backoff (cap about 30 seconds), as in DESIGN.md.
5. The NotificationBell: a dropdown listing the last 20 events of this session (order created, payment screenshot received, status changed) with relative time, an unread count dot, mark as read when opened, and a click opens that order in the detail sheet. Keep it in a small Zustand store with narrow selectors, and translate every text.
6. Deep link: the dashboard opens the order sheet from a URL like /orders?order=<id> (this is used by the emails in Step 5.4). Make sure a user without access to that order sees a clear message.
7. Remove any leftover of the old fake live-order timer and its TODO comments if still present.
8. Translated in en, ar and ur-Latn, RTL correct (toast position bottom-left in Arabic), mobile correct. Respect prefers-reduced-motion.
9. Run lint, typecheck, the RTL check, tests and a production build.

Stop after this step. Report what you built, with screenshots (toast, bell dropdown, Reconnecting state, Arabic).
```
CHECK: keep the dashboard open as owner. Send an order from your phone to the WhatsApp test number: the card, toast, chime and badge appear within 2 to 3 seconds without refreshing. Stop the API for a moment: the dot turns amber, then green again after it restarts.

---

## Step 5.3: Push notifications and the installable app  [Section 10.5]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.5 of docs/PROJECT_PLAN_v1.1.txt. Read the push_subscriptions and notification_settings tables in the Prisma schema and the Notifications tab of the Settings page.

STEP 5.3 ONLY: Web Push and the PWA (installable app).

Do exactly this:
1. Backend: web-push with VAPID keys from the environment (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT validated with Zod, listed in .env.example; add a script pnpm --filter @app/api push:generate-keys that prints a new key pair and tells me where to put them). POST /api/v1/push/subscribe (any logged-in user) saves or updates the user's subscription (endpoint and keys) in push_subscriptions with the tenant rules.
2. Sending: a function that sends a push to the owner and manager users of a hotel who have push enabled in their notification settings, through a BullMQ job with retries. Remove a subscription when the push service answers 404 or 410. Events that send a push: a new order, and a payment screenshot received. Status changes use only the live stream (decision from the owner, to avoid noise). The push text is translated in the receiving user's language and contains NO customer phone or address (for example "New order #45, Rs 1,800").
3. Frontend: a service worker (public/sw.js) that shows the notification and, when clicked, focuses or opens the dashboard at /orders?order=<id>. Ask for notification permission ONLY after a user click (a button in Settings > Notifications and in the bell menu), then subscribe and call the subscribe endpoint. Show the permission state clearly (not asked, allowed, blocked with a short help text). The Settings switch for push enables or disables sending for that user.
4. PWA: a web app manifest (name from src/config/brand.ts, short name, start_url /orders, display standalone, theme and background colors from DESIGN.md) and placeholder icons (192, 512 and a maskable icon) drawn from the gold rounded-square brand mark with the first letter, generated by a small script. The app must be installable from Chrome on Android and desktop.
5. Add a short note in the UI help text: on iPhone, push works only after "Add to Home Screen" (translated).
6. Web Push needs HTTPS except on localhost. Document in the README how to test on a phone through the tunnel.
7. Tests: subscribe endpoint with tenant isolation, sending only to opted-in owners and managers, removal of expired subscriptions, translated payloads, no phone or address in the payload.
8. Run lint, typecheck, tests and a production build.

Stop after this step. Report what you built.
```
CHECK: in Chrome, open Settings > Notifications, allow notifications, close the dashboard tab, then send a WhatsApp order: a notification appears and clicking it opens the order. Install the app from the browser's install button.

---

## Step 5.4: Owner emails  [Section 10.5]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.5 and Section 8.1 of docs/PROJECT_PLAN_v1.1.txt. Read the notification_settings table and the Notifications tab of the Settings page.

STEP 5.4 ONLY: owner emails (instant new-order email and the daily summary).

Do exactly this:
1. Environment variables validated with Zod and listed in .env.example: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM, APP_BASE_URL (the dashboard address used in email links).
2. nodemailer behind a small mail interface (so tests can use a fake). Sending goes through a BullMQ "email" queue with retries and backoff; permanent errors are logged and not retried. Never log passwords or full recipient lists.
3. New-order email: when an order is created and the hotel has email_on_new_order enabled, send an email to the notification email set in Settings (or to the owner's login email if empty). Content (Section 10.5): order number, customer name, items with quantities, total, payment type (COD or Online, and whether a screenshot was received), order type, and a button linking to APP_BASE_URL/orders?order=<id>. Do NOT include the customer's phone or full address in the email. The language follows the receiving owner's profile (en, ar, ur-Latn); Arabic emails are right-to-left. Simple, clean HTML in the DESIGN.md colors (midnight header, soft white body, one gold button with midnight text, no images required) plus a plain-text version. Subject line translated, for example "New order #45".
4. Daily summary email (optional per hotel, daily_summary switch): a repeatable BullMQ job that runs once per day at a time in the HOTEL's timezone (a constant, default 23:00), idempotent per hotel and day (a job id containing the date, so a restart does not send it twice). Content: number of orders, total sales, average order value, COD versus online, top 3 items, cancelled or rejected count. Skip sending when there were no orders unless a setting says otherwise (choose skip).
5. Respect the switches saved in the Notifications tab: if off, nothing is sent.
6. A preview script (pnpm --filter @app/api email:preview) that writes the email templates in the three languages with sample data to a git-ignored folder as .html files, so I can open them in a browser and check the look.
7. A script (pnpm --filter @app/api email:test <address>) that sends one test email through the real SMTP settings.
8. Tests: the email is queued on order creation only when the switch is on, correct language and RTL for Arabic, no phone or address in the content, the link is correct, daily summary idempotency and skip rules, retry and permanent error behaviour, and that all three language catalogs of email texts have the same keys.
9. Run lint, typecheck and tests.

Do not change the dashboard design. Stop after this step. Report what you built.
```
CHECK: run `email:preview` and open the three HTML files; run `email:test <your address>` and receive the mail; then send a WhatsApp order and receive the new-order email. Check the spam folder too.

---

## Step 5.5: Status messages to customers on WhatsApp  [Section 12, 13 Phase 5]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12 and Section 12.1 of docs/PROJECT_PLAN_v1.1.txt. Read the WhatsApp client, the outbound queue, the 24-hour window rule and the bot text catalogs from Phase 4.

STEP 5.5 ONLY: send the customer a WhatsApp message when the order status or the payment status changes.

Do exactly this:
1. When an order status changes (through the status endpoint), enqueue an outbound WhatsApp message to the customer in the customer's language (customers.language), using the bot text catalogs (en, ar, ur-Latn, with the same keys in all three; add the new keys and keep the hotel overrides mechanism). Statuses that send a message: ACCEPTED, PREPARING, READY (only for dine-in), OUT_FOR_DELIVERY, DELIVERED, REJECTED, CANCELLED. READY for a delivery order sends nothing (the next message is OUT_FOR_DELIVERY). Include the order number and the hotel name. No ETA invention.
2. Payment status changes: "Payment verified" sends a short confirmation. "Not received" sends a message asking the customer to send a clearer screenshot or contact the hotel.
3. Bot support so the "not received" message does not lead nowhere: if the customer sends an image while their latest online order has payment status "not received", attach it as a new payment_proofs row, set the payment status back to "awaiting verification", reply that the owner will check again, and publish a payment_proof.received event (live stream, push and the email rules from the earlier steps apply).
4. The 24-hour rule (DECISIONS.md): send free-form messages only inside the customer service window; if the window is closed do NOT send, log it clearly (order id, reason window_closed) and record it on the order_events row (a note field or a flag) so the dashboard can later show that the customer was not notified. Never send template messages in this phase.
5. Idempotency: one message per order_events row; retrying a job or repeating an API call must not send the same status message twice. Messages for different statuses are sent in order.
6. The status endpoint must not slow down or fail because WhatsApp is slow or down: the message is queued, and failures are retried by the outbound queue and then logged.
7. In the dashboard order sheet timeline, show a small icon or text when the customer was notified or not notified (window closed), translated, using existing styles only.
8. Tests with the fake WhatsApp client: each status sends the right translated message, READY for delivery sends nothing, window closed does not send and is recorded, no duplicates on retry, payment messages, the re-upload flow for "not received", and the catalogs have identical keys.
9. Run lint, typecheck and tests.

Stop after this step. Report what you built.
```
CHECK: place an order from your phone, then in the dashboard press Accept, Mark ready, Out for delivery, Delivered: your phone receives a message at each change (in your chosen language). Reject another order and see the rejection message.

---

## Step 5.6: Kitchen and rider live, settings wiring  [Section 9.5, 10.5]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 9.5 and Section 10.5 of docs/PROJECT_PLAN_v1.1.txt.

STEP 5.6 ONLY: make the kitchen and delivery screens live and wire the notification settings. Do not add features.

Do exactly this:
1. /kitchen: a chef sees a new order appear live when it becomes ACCEPTED, with a toast and the chime (if sound is on), and a finished order disappears when it moves on. Only kitchen-relevant data (items and quantities, notes). No phone, address or payment info, not even in the event data, the toast, the bell or the push.
2. /delivery: a rider sees an order appear live when it becomes READY (delivery orders), with a toast and chime, and sees address, customer name, phone and the cash to collect only for COD. A rider never sees payment proof.
3. The notification bell, toasts and sounds follow the role: the chef and rider only get events relevant to them; owner and manager get everything.
4. Wire the Settings > Notifications switches to the real settings API and behaviour: email on every new order, daily summary, push notifications, sound (the sound setting should be remembered for the user and applied to the sound toggle in the topbar), and the notification email address. Changes take effect immediately and are validated.
5. The topbar Live dot, reconnect and role-based events work for all roles. Test logging in as each seeded role.
6. Translated in en, ar and ur-Latn, RTL correct, mobile correct (kitchen and delivery are used on phones).
7. Run lint, typecheck, the RTL check, tests and a production build.

Stop after this step. Report what you built, with screenshots (chef view with a live order, rider view with COD and with online, Arabic).
```
CHECK: log in as chef in one window and as owner in another: accept an order as the owner and it appears in the kitchen within seconds, without any phone or address.

---

## Step 5.7: Tests, live test and Phase 5 review  [Section 13 Phase 5]

First do the live test yourself (Docker, API, worker, web, and the tunnel running):

1. Open the dashboard as owner in one window (Chrome) and as chef in another (private window). Allow notifications for the owner.
2. From your phone, place a WhatsApp order (COD) and another with an online payment screenshot.
3. Check, within 2 to 3 seconds: the card, toast, chime and badge on the dashboard; the push notification (try with the tab closed); the email.
4. Press Accept, Preparing, Out for delivery, Delivered: check the WhatsApp status message each time and that the chef and rider screens update live.
5. Press "Payment not received" on the online order, send a new screenshot from the phone, and check the flow.
6. Wait more than 24 hours without messaging (or simulate it in the database) and change a status: no message is sent, and the timeline says the customer was not notified.

Then give the agent this prompt:

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.5, Section 12 and Section 13 (Phase 5) of docs/PROJECT_PLAN_v1.1.txt.

STEP 5.7 ONLY: review Phase 5 against the plan, complete the tests and fix differences. Do not add new features.

Do exactly this:
1. Produce a table: each bullet of Phase 5 in Section 13 and each row of the owner alerts table in Section 10.5 (live dashboard, Web Push, email, optional WhatsApp to owner), with status OK or Different and the file that proves it. State clearly that "WhatsApp to owner" is intentionally NOT built (the plan calls it optional backup only), and that Web Push is sent only for new orders and payment screenshots.
2. Check these rules and report each as OK or Different: events are tenant-filtered and role-shaped; chef and rider never receive phone, address or payment data in events, toasts, bell, push or email; push and email contain no customer phone or address; secrets (SMTP, VAPID private key) are only in environment variables and .env.example is complete; no polling is used; the dashboard updates the cache with setQueryData and not full refetches (except once after reconnect); the Live dot states; sound unlock handling; the 24-hour rule for status messages; idempotency of status messages and daily summaries.
3. Add any missing tests, then run lint, typecheck, the whole test suite and a production build of both apps.
4. Write docs/NOTIFICATIONS_SETUP.md: a short guide written from what was built, explaining the live stream, the environment variables for SMTP and VAPID, how to generate VAPID keys, how to test push and email, the iPhone note, and how to run the daily summary check. Do not modify any other file in docs/.
5. Fix every Different item.

Stop after this step. Report the table, what you fixed, and what still differs and why.
```
CHECK: **Phase 5 is done** when your live test works end to end, the review table has no unexplained "Different" rows and the tests pass. Then tell me, and I will write the small-step prompts for Phase 6 (multi-tenant and hardening).

---

## Progress line (send after each step, in the same conversation)

```
Create or update PROGRESS.md in the project root: add one line for this step with the step number, what was done and today's date. Do not change anything else.
```
