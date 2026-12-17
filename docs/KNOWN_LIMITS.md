# Known Limits & Future Ideas (Verified Against Code & Section 18)

This document lists the honest technical and product limits of the current v1 release, verified directly against the codebase and Project Plan v1.1 (Sections 12 & 18).

---

## 1. WhatsApp Bot & Messaging Limits

| Limit | Verified Behaviour in Code | Reference |
|---|---|---|
| **Status updates only inside the 24-hour window** | Free-form WhatsApp updates (`ACCEPTED`, `PREPARING`, `READY` dine-in, `OUT_FOR_DELIVERY`, `DELIVERED`, `REJECTED`, `CANCELLED`, payment status) are sent only when `customers.last_inbound_at` is within 24 hours; otherwise `window_closed` is logged and marked on `order_events`. | [metaClient.ts](file:///d:/whatsapp-order-automation/apps/api/src/whatsapp/metaClient.ts), [DECISIONS.md](file:///d:/whatsapp-order-automation/DECISIONS.md) |
| **No Meta template messages** | Sending pre-approved Meta template messages outside the 24-hour window is intentionally out of scope in v1. | [DECISIONS.md](file:///d:/whatsapp-order-automation/DECISIONS.md) |
| **Pickup order type is not offered** | `ORDER_TYPE` offers **Delivery** and **Dine-in** only; Pickup is disabled in the bot even though `OrderType` in Prisma includes `pickup`. | [stateMachine.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/stateMachine.ts#L1572), [DECISIONS.md](file:///d:/whatsapp-order-automation/DECISIONS.md) |
| **Voice notes, video, stickers, and reactions ignored** | `SUPPORTED_INBOUND_TYPES` accepts `text`, `interactive`, `image`, `location`, and `document` only; audio/voice notes and stickers return no bot reply (`outboundActions: []`). | [stateMachine.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/stateMachine.ts#L56-L62), [stateMachine.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/stateMachine.ts#L637-L645) |
| **"Talk to agent" does not alert the dashboard** | Tapping `"Talk to agent"` or typing `"agent"` switches the conversation to `HUMAN` (`human_until = +2h`) and replies to the customer, but `EventHub` only publishes `order.created`, `order.updated`, and `payment_proof.received`—there is no agent-request alert or live chat inbox in the dashboard. | [stateMachine.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/stateMachine.ts#L888-L900), [eventHub.ts](file:///d:/whatsapp-order-automation/apps/api/src/events/eventHub.ts) |
| **Coexistence device limits** | Meta Coexistence works with WhatsApp Business mobile app, WhatsApp Web, and Mac, but **WhatsApp Desktop for Windows is not supported** and previously linked devices unlink during setup. | [PROJECT_PLAN_v1.1.txt](file:///d:/whatsapp-order-automation/docs/PROJECT_PLAN_v1.1.txt#L1340-L1342) |
| **Item quantity cap & no modifiers** | Maximum quantity per item is `20` (`BOT_LIMITS.MAX_QTY_PER_ITEM`); structured add-ons/modifiers (e.g., spice level, crust choice) are not modeled—separate variants are added as separate menu items. | [constants.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/constants.ts#L8) |

---

## 2. Payments, Notifications & Languages

| Limit | Verified Behaviour in Code | Reference |
|---|---|---|
| **No payment gateway integration** | Supports **Cash on Delivery (COD)** and **Online bank/wallet screenshot** upload only. Owners/managers must verify transfers manually in their own bank/wallet app. | [stateMachine.ts](file:///d:/whatsapp-order-automation/apps/api/src/bot/stateMachine.ts#L1966), [order-detail-sheet.tsx](file:///d:/whatsapp-order-automation/apps/web/src/components/orders/order-detail-sheet.tsx) |
| **Only 3 languages (`en`, `ar`, `ur-Latn`)** | Dashboard UI and WhatsApp bot catalogs support English, Arabic (RTL), and Roman Urdu (no Nastaliq Urdu script). | [i18n/request.ts](file:///d:/whatsapp-order-automation/apps/web/src/i18n/request.ts), [bot/i18n](file:///d:/whatsapp-order-automation/apps/api/src/bot/i18n/index.ts) |
| **No WhatsApp alerts to the owner** | Owner/manager alerts use Live Dashboard (SSE + chime), Browser Web Push, and Email; WhatsApp alerts to owners were intentionally deferred as optional backup. | [NOTIFICATIONS_SETUP.md](file:///d:/whatsapp-order-automation/docs/NOTIFICATIONS_SETUP.md#L86-L87) |
| **Web Push scope & iPhone PWA rule** | Push notifications are sent only to opted-in `owner` and `manager` users for `order.created` and `payment_proof.received` (not status updates). On iOS Safari, push works only after **Add to Home Screen**. | [NOTIFICATIONS_SETUP.md](file:///d:/whatsapp-order-automation/docs/NOTIFICATIONS_SETUP.md#L53-L58) |

---

## 3. Operations, Auth & Infrastructure Limits

| Limit | Verified Behaviour in Code | Reference |
|---|---|---|
| **No self-serve "Forgot password?" email flow** | The `"Forgot password?"` button on `/login` has no reset flow wired yet; password resets are handled by the hotel owner (`/team`) or `super_admin`. | [login/page.tsx](file:///d:/whatsapp-order-automation/apps/web/src/app/login/page.tsx#L299-L304) |
| **No `super_admin` web console** | Multi-hotel onboarding/management (`POST/GET/PATCH /api/v1/admin/restaurants`) exists as API endpoints and the `hotel:create` CLI, without a dedicated web UI page. | [admin.routes.ts](file:///d:/whatsapp-order-automation/apps/api/src/routes/admin.routes.ts), [createHotel.ts](file:///d:/whatsapp-order-automation/apps/api/src/scripts/createHotel.ts) |
| **Local disk payment-proof storage** | `LocalStorageProvider` stores proofs in `apps/api/storage/payment-proofs/<restaurant_id>` (persisted via Docker volume `payment_proofs`); an external S3/Cloudflare R2 `IStorageProvider` implementation is not added yet (backed up off-site via `rclone` in `docs/DEPLOY.md`). | [localStorageProvider.ts](file:///d:/whatsapp-order-automation/apps/api/src/storage/localStorageProvider.ts), [DEPLOY.md](file:///d:/whatsapp-order-automation/docs/DEPLOY.md) |
| **No dark mode in v1** | Light soft-white operational UI with midnight sidebar only (per `DESIGN.md` and Section 18). | [DESIGN.md](file:///d:/whatsapp-order-automation/DESIGN.md) |

---

## 4. Future Ideas (Post-v1 Roadmap Candidates)

- Meta template messages for status updates outside the 24-hour window (with per-hotel opt-in and template management).
- Dashboard alert + lightweight inbox view for `"Talk to agent"` customer handoff requests.
- Pickup fulfillment flow (already allowed in the `OrderType` database enum).
- Voice-note transcription (for Roman Urdu / Arabic / English voice orders).
- Menu item variants/add-ons (sizes, toppings, spice levels) and item photo uploads in `/menu`.
- Self-service forgot-password email flow and `super_admin` web panel.
- Direct Cloudflare R2 / S3 `IStorageProvider` implementation when scaling beyond a single VPS volume.
- Online payment gateway integration (JazzCash / Easypaisa / Stripe) and optional dark mode.
