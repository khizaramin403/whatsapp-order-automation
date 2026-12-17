# Client FAQ (For Hotel & Restaurant Owners)

Plain-language answers to the questions hotel and restaurant owners ask most often, reflecting exactly what the system does today.

---

### 1. What happens if our internet or electricity goes down?
- The WhatsApp bot and dashboard run on cloud servers 24/7, so **customers can still browse your menu and place orders** even if your restaurant Wi-Fi goes down.
- New orders wait safely in the server database and queue. As soon as your PC, tablet, or phone reconnects (even on 4G/5G mobile data), the dashboard syncs automatically and shows every order.
- Automated WhatsApp status updates require an internet connection when staff click status buttons on `/orders`, `/kitchen`, or `/delivery`.

### 2. What if a customer sends a voice note or a photo?
- **Voice notes (audio), videos, and stickers:** Voice-note ordering is **not available yet**—the bot safely ignores audio/video/stickers without crashing. Customers order by tapping the interactive menu lists/buttons or typing text (in English, Arabic, or Roman Urdu).
- **Photos / payment screenshots:**
  - When a customer chooses **Online Payment** (or re-sends after you mark `"Payment not received"`), the bot accepts image screenshots (`JPG`, `PNG`, `WEBP`) or `PDF` receipts up to **5 MB** and attaches them to the order for you to check.
  - Sending a random photo during normal menu browsing does **not** place a food order—the bot asks the customer to pick from the menu or type their order.

### 3. What if I want to reply personally to a customer? (Human Takeover)
- **If you use Coexistence (WhatsApp Business mobile app + Cloud API):** Whenever you type a reply directly to a customer from your WhatsApp Business app, the bot **automatically pauses for 2 hours** for that customer so it never interrupts your conversation.
- **If the customer taps "Talk to agent" or types `"agent"`:** The bot pauses for **2 hours** and tells the customer to wait for staff.
  - *Note:* An in-dashboard live chat inbox and a separate dashboard alert for `"agent"` requests are **not available yet**—you reply directly from your WhatsApp Business app (in Coexistence mode).
- After 2 hours (or sooner if the customer types `menu`, `bot`, or `cancel`), the automated menu bot resumes automatically.

### 4. How are online payment screenshots verified?
- **You always verify the money in your own bank or mobile wallet app** (JazzCash, Easypaisa, Meezan, etc.) before accepting or preparing the order.
- The system **does not** verify bank transfers automatically—any screenshot shown in the Order Detail panel is only a visual hint (and the dashboard reminds you of this).
- Once you confirm the money arrived, click **Payment Verified** and **Accept**. If it did not arrive, click **Not Received**—the bot automatically messages the customer asking for a clearer screenshot, which attaches right to the same order.
- Automated payment gateway integration (instant card/wallet checkout) is **not available yet**.

### 5. What does it cost?
- **Software:** Your simple monthly subscription (no per-order commission from us).
- **WhatsApp (Meta Cloud API):** You connect your own Meta Business account and **pay Meta directly** at Meta's official rates:
  - Messages sent by customers to you are **free**.
  - Free-form replies sent by the bot inside the **24-hour customer service window** include Meta's free monthly allowance (1,000 service conversations per number per month as of late 2026; beyond that, Meta charges per delivered message—verify current rates on Meta's pricing page).
  - Messages you type manually in the WhatsApp Business app (in Coexistence mode) are **free**.

### 6. How is our restaurant and customer data protected?
- **Strict hotel isolation:** Your menu, customers, orders, and analytics belong only to your hotel. Both the application code and PostgreSQL **Row Level Security (RLS)** enforce hotel-by-hotel separation so no other restaurant can ever see or edit your data.
- **Role-based staff access:** Chefs see only dish names/quantities (no customer phone, address, or payment info). Riders see only delivery-ready orders, address/phone, and COD cash to collect (no payment screenshots or analytics).
- **Encrypted connections & secrets:** All dashboard and API traffic uses **HTTPS**, staff passwords are hashed with **bcrypt**, and your WhatsApp API access token is **encrypted at rest** (`AES-256-GCM`) in the database.
- **Private payment screenshots & automated cleanup:** Screenshots are stored outside public web folders, viewed only by authorized owners/managers, and automatically deleted after **180 days** (with daily encrypted database backups).

### 7. What features are not available yet?
- **Pickup / self-collection orders:** Only **Delivery** and **Dine-in** are offered right now (`Pickup` is not available yet).
- **WhatsApp alerts to the owner:** Owners receive alerts via the **Live Dashboard** (with sound), **Browser Push** (and PWA on Android/iPhone Home Screen), and **Email**—WhatsApp messages to the owner's personal phone are not available yet.
- **Messages outside 24 hours (Meta templates):** Status updates are sent only inside Meta's 24-hour window; template messages outside 24 hours are not available yet.
- **Other languages:** Currently supports **English**, **Arabic (RTL)**, and **Roman Urdu** only.
