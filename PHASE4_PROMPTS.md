# PHASE 4: WhatsApp automation (steps 4.0 to 4.8)

Plan references: Section 12 (bot flow, number setup, cost), Section 8.2 (bot languages), Section 4 (architecture and order data flow), Section 10.4 (rate limits), Section 13 Phase 4, DECISIONS.md, PERFORMANCE.md.

How to use:
- Start a NEW conversation for Phase 4. Paste one step at a time (only the text inside the ``` box). After each step do the CHECK, then send the progress line (end of this file) and push to GitHub.
- Docker Desktop must be running. Step 4.0 is done by YOU (no agent). Steps 4.1 to 4.8 are for the agent.
- Never paste secrets (tokens, app secret) in the agent chat. They go only into `apps/api/.env`.
- The 9 steps: 4.0 your Meta setup, 4.1 webhook and queue, 4.2 WhatsApp sender and token encryption, 4.3 bot core and languages, 4.4 menu, cart and typed orders, 4.5 order flow to confirmation, 4.6 safety rules, 4.7 tests, 4.8 live test on your phone and review.
- Not in this phase (Phase 5): live dashboard updates (SSE), push, email, and status messages to customers (Accepted, Preparing...). In Phase 4 a new order only appears on the dashboard after a refresh.

---

## Step 4.0: Your Meta setup (manual, no agent)

Meta changes its screens often, so names below may differ a little. If a screen does not match, send me a screenshot.

1. Go to developers.facebook.com, log in, and open "My Apps". Create an app: choose the business or "Other" type, and a name such as "Order Bot". Add the product **WhatsApp**.
2. In the app, open **WhatsApp > API Setup**. Meta gives you a **test phone number** and shows:
   - **Phone number ID**
   - **WhatsApp Business Account ID**
   - a **temporary access token** (it expires after about 24 hours; later we use a permanent token from a System User)
3. In the same screen, under "To", add **your own phone number** as a recipient and confirm the code. The test number can only message numbers you add here (up to 5).
4. Open **App settings > Basic** and copy the **App secret**.
5. Make up a long random **verify token** (for example 30 random letters and digits). Keep it for step 7.
6. Install Cloudflare Tunnel: download `cloudflared` for Windows (Cloudflare docs), then in a terminal run
   `cloudflared tunnel --url http://localhost:4000`
   It prints a public address like `https://something.trycloudflare.com`. This address changes every time you restart it, and you must update it in Meta each time. (ngrok is an alternative: `ngrok http 4000`.)
7. Later, after Step 4.1 is done and the API is running: in **WhatsApp > Configuration > Webhook** press Edit and set
   - Callback URL: `https://<your-tunnel-address>/api/v1/webhooks/whatsapp`
   - Verify token: the one from step 5
   Then press Verify and Save, and under "Webhook fields" **subscribe to `messages`**.
8. Put these values in `apps/api/.env` yourself (the agent will add the variable names to `.env.example` in Step 4.1 and 4.2): app secret, verify token, phone number ID, business account ID, access token. Also generate a 32-byte key for token encryption (the agent will show you the command in Step 4.2).

Business verification and a real (non-test) number are only needed when you go live (Phase 7). The test number is enough for all of Phase 4.

---

## Step 4.1: Webhook, message storage and the queue  [Section 4, 10.4, 12]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 4 (architecture and the order data flow), Section 10.4 and Section 12 of docs/PROJECT_PLAN_v1.1.txt. Read the schema of the messages, customers, conversations and restaurant_whatsapp tables in apps/api/prisma/schema.prisma.

STEP 4.1 ONLY: the WhatsApp webhook, message storage and the queue and worker skeleton in apps/api.

Do exactly this:
1. Add the environment variables (validated with Zod, listed in .env.example, no secrets committed): WA_APP_SECRET, WA_VERIFY_TOKEN, WA_API_VERSION (use the current Graph API version from Meta's documentation), WA_GRAPH_BASE_URL (default https://graph.facebook.com).
2. GET /api/v1/webhooks/whatsapp: webhook verification (hub.mode, hub.verify_token, hub.challenge) as in Meta's documentation.
3. POST /api/v1/webhooks/whatsapp: it must receive the RAW request body (use a raw body parser only on this route, before the JSON parser), verify the X-Hub-Signature-256 header (HMAC SHA-256 with WA_APP_SECRET, timing-safe comparison) and reject invalid signatures with 401 without processing. Apply the webhook rate-limit preset (high limit).
4. Parse the payload: entry, changes, value.metadata.phone_number_id, value.contacts (customer name), value.messages (types: text, interactive button_reply and list_reply, image, location; other types are stored and ignored by the bot) and value.statuses (store or ignore, do not crash).
5. Find the hotel from phone_number_id using restaurant_whatsapp. If unknown, log a warning and return 200.
6. For each inbound message: upsert the customer by (restaurant_id, phone) with name; insert a row in messages with the unique wa_message_id (if it already exists, it is a duplicate: do nothing and do not enqueue); then enqueue a BullMQ job and return 200 OK immediately. The webhook must do nothing slow.
7. BullMQ + Redis: a queue module and a separate worker process with its own start script (pnpm --filter @app/api worker, and add it to the root dev script). The worker, for now, only logs "message received" with the hotel id and message id. Concurrency: process messages of the SAME customer one at a time and in order (for example a per-conversation Redis lock), different customers in parallel. Retries with backoff.
8. Never log full phone numbers or tokens: mask them (for example +92300****567).
9. A development script (pnpm --filter @app/api whatsapp:simulate) that sends a signed fake webhook POST to the local API (using WA_APP_SECRET) with a text message, so the flow can be tested without Meta.
10. Tests (Vitest + Supertest): verification GET, a valid signature accepted, an invalid or missing signature rejected, a duplicate wa_message_id stored once and enqueued once, an unknown phone_number_id returns 200 and stores nothing, hotel lookup by phone_number_id.
11. Run lint, typecheck and tests.

Do not send any WhatsApp messages and do not build the bot yet. Stop after this step. Report what you created and how to run the API, the worker and the simulate script.
```
CHECK: tests pass. Run the API and the worker, then run the simulate script: the worker prints "message received" and the message appears in the `messages` table (Prisma Studio). Running the simulate script twice with the same message id stores it once.

---

## Step 4.2: WhatsApp sender, token encryption and the 24-hour rule  [Section 12, 12.1, 10.4]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12, Section 12.1 and Section 10.4 of docs/PROJECT_PLAN_v1.1.txt.

STEP 4.2 ONLY: the WhatsApp send client, encrypted tokens and the 24-hour window rule in apps/api.

Do exactly this:
1. Token encryption: a small module that encrypts and decrypts the WhatsApp access token with AES-256-GCM using a 32-byte key from the environment (WA_TOKEN_ENC_KEY, validated with Zod; document in .env.example how to generate one with a one-line command). Tokens are stored in restaurant_whatsapp.access_token_enc and never logged or returned by any API.
2. A script (pnpm --filter @app/api whatsapp:connect) that connects the demo hotel's WhatsApp number: it reads WA_PHONE_NUMBER_ID, WA_BUSINESS_ACCOUNT_ID and WA_ACCESS_TOKEN from the environment and stores them in restaurant_whatsapp (token encrypted). It can be re-run to replace an expired token. Document it in the README.
3. A WhatsApp client behind an interface (so tests can use a fake): sendText, sendButtons (reply buttons, maximum 3), sendList (interactive list), markAsRead, and downloadMedia (get media URL by id, then download the bytes with the access token). Use the Meta Cloud API endpoints of the version in WA_API_VERSION. Check Meta's CURRENT documentation for message formats and for the limits on button titles, list row titles, descriptions, rows per list and body length, and put those limits in one constants file with comments naming the doc page. The client must validate and truncate safely against these limits and fail loudly (a clear error) if a message cannot fit.
4. The 24-hour customer service window: record the time of the last inbound customer message (conversations or customers table). The client must refuse to send free-form messages when the window is closed: it returns a typed result "window_closed" and logs it; it never sends templates in this phase (DECISIONS.md).
5. Sending goes through a BullMQ "outbound" queue with a limiter (messages per second per hotel number, configurable), retries with backoff for temporary errors (network, 429, 5xx), and no retry for permanent errors (invalid token, invalid recipient). Save each outbound message in the messages table (direction out, wa_message_id from the response).
6. Handle expired or invalid tokens clearly: log an error with a clear message "WhatsApp token invalid or expired for hotel X" and stop retrying.
7. Tests with a fake HTTP server or mocked fetch: payload shapes for text, buttons and list; limits validation; window closed refusal; retry on 5xx; no retry on invalid token; encryption round trip; token never present in logs.
8. Run lint, typecheck and tests.

Do not build the bot logic. Stop after this step. Report what you created and the limits you found in Meta's documentation.
```
CHECK: tests pass. Then do a real send: run `whatsapp:connect`, send a message to your phone using a small dev script or a REST call the agent shows you. Note: free-form messages only work if you messaged the test number first (24-hour window), so send "hi" from your phone to the test number first.

---

## Step 4.3: Bot core, languages and the menu list  [Section 12, 8.2]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12 (states and rules) and Section 8.2 of docs/PROJECT_PLAN_v1.1.txt. Read the conversations, customers and menu tables in the Prisma schema.

STEP 4.3 ONLY: the bot core, language selection and showing the menu.

Do exactly this:
1. Bot text catalog: apps/api/src/bot/i18n with en.json, ar.json and ur-Latn.json (keys, not hard-coded strings, with real Arabic and real Roman Urdu texts). Per-hotel overrides from the hotel settings (welcome message and payment message per language, from the Settings page) with fallback to the default catalog. A small function t(language, key, params).
2. State machine (apps/api/src/bot): states exactly as Section 12: LANGUAGE, MENU, CART, ORDER_TYPE, ADDRESS, PAYMENT_METHOD, AWAITING_SCREENSHOT, CONFIRMED, HUMAN. State and cart live in the conversations table (state, cart_json, context_json), never in memory. The worker calls the state machine for every inbound message; the state machine returns the actions (messages to send, state changes) so it can be tested without WhatsApp.
3. First message of a new customer (or a customer without a language): ask the language with 3 reply buttons: English, Roman Urdu, العربية. Save customers.language. The word "language" (in any of the three languages) lets the customer change it at any time.
4. After the language: the hotel's welcome text, then the menu. The menu is shown with interactive lists respecting Meta's limits from the constants file: first a list of categories, then a list of the items of the chosen category (with price and a short description), and a "Next page" row when a category has more items than fit. Names and descriptions come from menu_translations in the customer's language, with fallback to English; unavailable items are hidden or shown as unavailable (choose hiding). Prices formatted with Intl using the hotel's currency.
5. A customer who sends the word "menu" (any language) gets the menu again at any state that allows it.
6. Every step offers "Cancel" and "Talk to agent" as specified in Section 12: add them as buttons or list rows where Meta's limits allow; if not, accept the words as typed commands in all three languages and mention them in the text. "Cancel" resets the conversation to the start. "Talk to agent" moves to HUMAN and sets human_until (see Step 4.6; for now only set the state and send one message).
7. Unexpected input handling: if the customer writes something the current state does not understand, reply with a short help message in their language and repeat the last question, never crash.
8. Mark inbound messages as read.
9. Tests: the state machine with a fake WhatsApp client for the language step, change of language, menu pagination, fallback to English, unavailable items hidden, and commands in all three languages.
10. Run lint, typecheck and tests.

Do not build the cart, order or payment steps yet. Stop after this step. Report what you built.
```
CHECK: tests pass. On your phone: send "hi" to the test number. You get the language buttons, then the welcome text and the category list, then the items. Repeat in Arabic and Roman Urdu.

---

## Step 4.4: Cart and typed orders  [Section 12, 8.2]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12 and Section 8.2 of docs/PROJECT_PLAN_v1.1.txt.

STEP 4.4 ONLY: the cart, quantities and understanding typed orders.

Do exactly this:
1. Choosing an item from the list asks for the quantity with reply buttons (1, 2, 3) plus a way to type another number (accept numbers typed in Western or Arabic-Indic digits). Then show the cart summary (items, quantities, line totals, subtotal) with buttons "Add more", "Confirm order" and "Cancel", or the equivalent that fits Meta's limits.
2. Cart editing: a way to remove an item or clear the cart (list rows or typed commands in all three languages).
3. Text normalization module for matching: lowercase; trim and collapse spaces; strip accents and Arabic diacritics (tashkeel and tatweel); unify Arabic letter variants (alef forms to plain alef, alef maqsura to yaa, ta marbuta to haa); convert Arabic-Indic and Persian digits to 0-9; remove punctuation. Unit-test this module thoroughly.
4. Free-text order understanding (a convenience, buttons and lists remain the main path): match the typed text against item names and aliases of all three languages from menu_translations after normalization. Understand a quantity in digits or common number words in English, Roman Urdu (for example ek, do, teen) and Arabic (for example واحد, اثنين, ثلاثة). Support a message with several items ("ek beef burger aur do fries"). If one item matches clearly, add it to the cart and show the summary; if several items could match, ask with a list of the candidates; if nothing matches, say so and show the menu. Never add anything when unsure.
5. Respect item availability and a maximum quantity per item (a constant, for example 20).
6. Tests: normalization, matching with aliases in each language, quantities in words, multiple items, ambiguous matches, no match, unavailable items.
7. Run lint, typecheck and tests.

Do not build the delivery, address or payment steps yet. Stop after this step. Report what you built.
```
CHECK: tests pass. On your phone, order "ek beef burger" in Roman Urdu and the Arabic equivalent, and also with the list.

---

## Step 4.5: Order flow to confirmation  [Section 12, 4.1, 11]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12, Section 4.1 and Section 11 of docs/PROJECT_PLAN_v1.1.txt. Read the createOrder service function from Phase 3 (Step 3.4).

STEP 4.5 ONLY: from the cart to a confirmed order.

Do exactly this:
1. ORDER_TYPE: ask Delivery or Dine-in (reply buttons). Pickup is NOT offered (DECISIONS.md).
2. ADDRESS (delivery only): ask for the address as text or as a WhatsApp location pin; save the text or the latitude and longitude on the order and as customers.last_address. Offer to reuse the last address of a returning customer with buttons. For dine-in ask for the table number or name instead, as an optional note.
3. Checks before continuing: minimum order and delivery fee from the hotel settings; show the delivery fee and the total. If the minimum is not reached, explain and return to the cart. Use the delivery area note from settings as text only (no geofencing in v1).
4. PAYMENT_METHOD: ask Cash on Delivery or Online Payment (buttons).
5. COD: show the order summary and ask for a final confirmation, then call createOrder (one transaction: order, order_items with snapshots, first order_event) with payment_method cod and payment_status pending. Reply with the confirmation text (order number, total, and a short "the hotel will confirm" line).
6. Online: send the hotel's payment account number and instructions from the settings (Payments tab), then go to AWAITING_SCREENSHOT. When the customer sends an image: download it with the media API, store it through a StorageProvider interface (the implementation saves to a local folder apps/api/storage/payment-proofs/<restaurant_id>/, git-ignored, with random file names), create the payment_proofs row, create the order with payment_method online and payment_status awaiting verification, and reply that the owner is checking the payment. The bot NEVER verifies the screenshot itself. If the customer sends text instead of an image, remind them; accept only images (and PDFs if Meta allows) up to a size limit constant.
7. Add the endpoint GET /api/v1/orders/:id/payment-proof (owner and manager only, tenant checked, streams the stored file with the correct content type, never lists other hotels' files) and connect the dashboard's payment screenshot viewer in the order sheet to it (this is needed for the screenshot viewer described in Section 9.5). Keep the UI otherwise unchanged.
8. After CONFIRMED the conversation returns to a state where "menu" starts a new order. A customer who writes "cancel" for their last order: if that order is still PENDING, cancel it (status CANCELLED with an order_event) and confirm; otherwise tell them to contact the hotel.
9. The order appears in the dashboard Orders board (after a refresh) in the New column with all data (customer name and phone, items, address, payment).
10. Tests: the full COD flow and the full online flow in all three languages with the fake WhatsApp client; minimum order; returning customer address; image download and storage (with a fake media API); wrong input at each step; cancel while PENDING and while ACCEPTED; the payment-proof endpoint with tenant isolation tests (hotel A cannot read hotel B's file) and role tests (chef and rider denied).
11. Run lint, typecheck and tests.

Do not build SSE, push, email or customer status messages. Stop after this step. Report what you built.
```
CHECK: tests pass. On your phone: place a COD order and an online order with a screenshot, then refresh the dashboard: both appear and you can open the screenshot in the order sheet.

---

## Step 4.6: Safety rules  [Section 12, 10.4]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12 and Section 10.4 of docs/PROJECT_PLAN_v1.1.txt.

STEP 4.6 ONLY: opening hours, human takeover and spam protection in the bot.

Do exactly this:
1. Opening hours: using the hotel's opening hours and timezone from the settings, if the hotel is closed the bot does not take orders. It replies (in the customer's language) with the hotel's hours and says when it opens next. A customer who started an order before closing can still finish it only if the plan allows; keep it simple: closed means no new order steps, only the closed message.
2. Human takeover: "Talk to agent" sets the state HUMAN and conversations.human_until to now plus a constant (default 2 hours, from configuration). While human_until is in the future the bot stays silent for that customer (it stores the incoming messages but sends nothing), except it still answers the word "menu" or "bot" by returning to the bot. After human_until the bot resumes.
3. Owner replies from the WhatsApp Business app (Coexistence mode, Section 12.1): handle Meta's message echo webhook so that when the owner types directly to a customer, human_until is set for that customer. Check Meta's CURRENT documentation for the exact webhook field name and payload of message echoes for Coexistence and implement it; if it cannot be tested on the test number, say so clearly and cover it with a simulated payload test.
4. Per-customer spam limit (Section 10.4): about 20 messages per minute per customer and hotel (configurable constant); beyond that, temporarily block that customer for a configurable time (default 10 minutes), send ONE short notice, then ignore messages silently until the block ends. Counters in Redis.
5. Delivery area and minimum order checks already exist from Step 4.5; make sure messages are clear in all three languages.
6. Inactive conversations: if a conversation is idle for a long time (constant, default 2 hours) in the middle of an order, the next message starts from the beginning with a short note instead of continuing with stale state. Do not delete carts of confirmed orders.
7. Tests: closed hotel in different timezones, human takeover start and expiry, "menu" returning from HUMAN, echo handling with a simulated payload, spam limit and block, idle reset.
8. Run lint, typecheck and tests.

Stop after this step. Report what you built and anything that could not be tested on the Meta test number.
```
CHECK: tests pass. Set the hotel's opening hours so it is closed now and message the bot: you get the closed message. Try "Talk to agent": the bot goes silent.

---

## Step 4.7: Tests and hardening of the bot  [whole Phase 4]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first.

STEP 4.7 ONLY: complete the test coverage and harden the bot. Do not add features.

Do exactly this:
1. Make sure there are tests for every item below, and add whatever is missing: signature check; duplicate messages; tenant routing by phone_number_id (two hotels with different numbers must never mix menus, orders or customers); same-customer message ordering and the per-conversation lock under quick double messages; the complete COD and online flows in en, ar and ur-Latn; language change at any state; every typed command in the three languages; menu pagination limits; messages never exceed Meta's limits in any language (test every bot text in every language against the limits constants); window closed behaviour; token invalid behaviour; opening hours; human takeover; spam limit; idle reset; payment proof storage and access control.
2. Add a test that checks the three bot catalogs (en, ar, ur-Latn) have exactly the same keys and no empty values.
3. Make the worker resilient: a failing job never crashes the worker; unexpected errors are logged with the message id (masked data only); after retries are exhausted the job goes to a failed list that can be inspected, and the customer is NOT left without any reply when a temporary error happens (send a short apology if the window is open, once).
4. Check logs for secrets and full phone numbers and fix anything found.
5. Run lint, typecheck, the whole test suite and a production build of both apps.

Stop after this step. Report the list of test files, the number of passing tests, and what you hardened.
```
CHECK: the whole suite passes.

---

## Step 4.8: Live test on your phone and Phase 4 review  [Section 12, 13 Phase 4]

First do the live test yourself, with the tunnel and the Meta webhook set up (Step 4.0):

1. Start Docker, the API, the worker and the web app. Start the tunnel and update the webhook URL in Meta if the tunnel address changed.
2. From your phone (added as a recipient) message the test number in turn:
   - English: language, menu, add an item from the list, "Add more" with a typed item, delivery with a location pin, COD, confirm.
   - Roman Urdu: typed order like "ek beef burger aur do fries", delivery with a typed address, online payment with a screenshot.
   - Arabic: dine-in, COD.
3. Refresh the dashboard: every order is there with the correct customer, items, address, payment and screenshot.
4. Try: "cancel" before confirming, "Talk to agent", an unavailable item, a wrong input at each step, and sending 25 messages quickly.

Then give the agent this prompt:

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12 and Section 8.2 of docs/PROJECT_PLAN_v1.1.txt.

STEP 4.8 ONLY: review Phase 4 against the plan and fix differences. Do not add new features.

Do exactly this:
1. Produce a table: each bullet of Phase 4 in Section 13 and each rule of Section 12 and Section 8.2 (states, language choice, Cancel and Talk to agent at every step, interactive lists and buttons first, free text as a convenience, opening hours, human takeover, delivery area and minimum order, payment screenshot rule, marketing messages never sent, bot texts per hotel overrides, menu translations with fallback, normalization, button and list limits). Status OK or Different, with the file that proves it.
2. List every difference between what Meta's current API allows and what the plan assumes (for example limits on rows or buttons) so I can decide.
3. Check that WhatsApp tokens are encrypted at rest and never logged, that the webhook verifies signatures on the raw body, that hotel routing is by phone_number_id only, and that no customer data of one hotel can reach another.
4. Write docs/WHATSAPP_SETUP.md: a short guide, written from what was built, explaining how to connect a hotel's WhatsApp number (the whatsapp:connect script, the webhook URL, subscribed fields, environment variables, how to replace an expired token and how to run the worker). Do not modify any other file in docs/.
5. Fix every Different item. Run lint, typecheck, all tests and a production build.

Stop after this step. Report the table, what you fixed, and what still differs and why.
```
CHECK: **Phase 4 is done** when your live test works in all three languages, the review table has no unexplained "Different" rows and the tests pass. Then tell me, and I will write the small-step prompts for Phase 5 (live dashboard alerts, push and email).

---

## Progress line (send after each step, in the same conversation)

```
Create or update PROGRESS.md in the project root: add one line for this step with the step number, what was done and today's date. Do not change anything else.
```
