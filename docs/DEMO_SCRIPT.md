# 5-Minute Live Client Demo Script

Use this script to show hotel and restaurant owners how the system works end to end—from a customer sending `"hi"` on WhatsApp to live dashboard alerts, kitchen/rider screens, customer status updates, and analytics.

---

## Before the Call (2 minutes)

1. Confirm your demo environment is seeded (`demo:create` only needs to be run once, or to reset the entire 14-day demo):
   ```bash
   pnpm --filter @app/api demo:create "Demo Restaurant"
   ```
   *(If you already ran a live demo earlier today and want to clear only today's test orders while keeping the 14-day analytics history, run:)*
   ```bash
   pnpm --filter @app/api demo:reset-today
   ```
2. Open **three browser windows** side by side (or 1 regular window + 2 private windows) and log in with the passwords printed by `demo:create`:
   - **Window 1 (Owner):** `/orders` (`owner@demo-restaurant.local`) — make sure sound is toggled **On** in the topbar and click once on the page so browser audio is unlocked.
   - **Window 2 (Chef):** `/kitchen` (`chef@demo-restaurant.local`) — resize narrow like a kitchen tablet/phone if helpful.
   - **Window 3 (Rider):** `/delivery` (`rider@demo-restaurant.local`) — resize narrow like a phone.
3. Have your **phone with WhatsApp** ready (connected to your demo WhatsApp number).

---

## Live Demo Flow (~5 minutes)

### Minute 0:00 – 1:30 | Customer places an order on WhatsApp

- **Say:** *"Here is what your customer experiences on WhatsApp—no app to download, no website link needed. They message your restaurant number just like texting a friend."*
- **Do (on your phone):**
  1. Send **`hi`** to the demo WhatsApp number.
  2. When the language buttons arrive, tap **English** (mention that **Roman Urdu** and **العربية** work identically).
  3. Show the interactive menu list (**View categories** -> **Burgers & Rolls** -> **Zinger Burger** -> quantity **2**), OR type **`2 zinger and 1 biryani`** to show free-text understanding.
  4. Tap **Confirm order**, choose **Delivery**, type a sample address (`House 12, Model Town`), and choose either:
     - **Cash on Delivery** (tap **Confirm order**), **or**
     - **Online Payment** (point out the hotel's JazzCash / bank account text, send a sample payment image, and explain that the owner always confirms money in their bank app before accepting).

### Minute 1:30 – 2:30 | Live arrival on the Owner Dashboard

- **Say:** *"Watch the owner dashboard—without refreshing the page, the new order arrives within 2 to 3 seconds with a chime and notification."*
- **Click (Window 1 — Owner on `/orders`):**
  1. Point to the **Sonner toast**, **sound chime**, **Notification bell**, and the **New** column card + sidebar badge.
  2. Click the new order card to open the **480px Order Detail Sheet** (customer name, tap-to-call link, itemized snapshot, totals, timeline).
  3. If it was an Online order, click **View screenshot** to show the private payment proof viewer, point out the reminder that screenshots are only a hint, and click **Verify Payment**.
  4. Click the single gold **Accept** button.

### Minute 2:30 – 3:30 | Live Kitchen & Rider handoff + WhatsApp customer updates

- **Say:** *"The moment the owner accepts, the kitchen sees it instantly—and notice the chef never sees the customer's phone number, address, or payment details."*
- **Click (Window 2 — Chef on `/kitchen`):**
  1. Show the order appearing live with only dish names and quantities.
  2. Click **Start preparing**, then **Mark ready** (big 44px tap targets built for phone/tablet use).
- **Say:** *"As soon as the kitchen marks a delivery order ready, it moves to the rider screen, and the customer automatically receives WhatsApp status updates along the way."*
- **Click (Window 3 — Rider on `/delivery`):**
  1. Show the order appearing live with customer name, phone, delivery address, and **Cash to collect** (only on COD orders; `Paid Online` on online orders, with no payment screenshot exposed).
  2. Click **Out for delivery**, then **Delivered**.
- **Do (on your phone):** Show the WhatsApp status messages that arrived automatically at each stage.

### Minute 3:30 – 4:30 | Analytics, Menu, and Multilingual Dashboards

- **Say:** *"At the end of the day, the owner gets clean sales numbers—and staff can run the entire dashboard in English, Arabic, or Roman Urdu."*
- **Click (Window 1 — Owner):**
  1. Open **`/analytics`** and toggle **Today / 7d / 30d**: point out total sales, orders, average order value, COD share, peak hours bar chart, and top-selling items.
  2. Click the **Language switcher** in the topbar:
     - Switch to **Roman Urdu** (`ur-Latn`) for local staff comfort.
     - Switch to **العربية** (`ar`) to show full **right-to-left (RTL)** layout mirroring and Arabic numerals/fonts.
  3. Switch back to **EN**.

### Minute 4:30 – 5:00 | Wrap-up & Next Steps

- **Say:** *"Every hotel runs in its own isolated workspace with automated backups and no per-order commission from us. We can onboard your menu and go live on your WhatsApp number right away."*

---

## 5 Questions Clients Usually Ask (Honest Answers from Section 12)

1. **How much does it cost?**
   - **Answer:** *"You pay our simple monthly software fee (no per-order commission), plus Meta's standard WhatsApp Cloud API charges directly on your own WhatsApp account. Customer messages to you are free, and Meta includes the first 1,000 service replies per number per month inside the 24-hour customer window for free (after that, about \$0.01 USD per delivered message in Pakistan—always verify current Meta pricing). Messages you type yourself in the WhatsApp Business app are free."*

2. **Who pays Meta?**
   - **Answer:** *"You (the hotel/restaurant) connect your own Meta Business account and billing card directly to Meta, so you have full ownership of your WhatsApp number and pay Meta directly at their official rate with zero markup."*

3. **What if our restaurant number is already on WhatsApp?**
   - **Answer:** *"You have two options. Option 1 (cleanest): use a dedicated new SIM number on the WhatsApp Cloud API and manage everything from the dashboard. Option 2: keep your existing WhatsApp Business app number using Meta **Coexistence**, so you can still reply from your phone app, WhatsApp Web, or Mac while our bot handles orders. Note that WhatsApp Desktop for Windows is not supported in Coexistence, previously linked devices are logged out during setup, and Coexistence depends on country availability."*

4. **How long does it take to get set up?**
   - **Answer:** *"Creating your hotel account, entering your menu, and training your staff takes about 15 to 30 minutes. The only slow step is Meta Business verification for a production phone number, which can take several business days depending on your business documents—we start that on day one."*

5. **What if the internet or power goes down at the restaurant?**
   - **Answer:** *"The WhatsApp bot and dashboard run in the cloud 24/7, so customers can still place orders and receive confirmations even if your restaurant Wi-Fi drops. Incoming orders wait safely in the server queue and appear on your dashboard the moment you reconnect—or your staff can immediately open the dashboard on a mobile phone using 4G/5G."*
