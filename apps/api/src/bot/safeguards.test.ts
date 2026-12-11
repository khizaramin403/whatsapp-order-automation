import crypto from "crypto";
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { redis } from "../config/redis";
import type { IWhatsappClient } from "../whatsapp/client.interface";
import { createDirectClientDispatcher, handleInboundMessage } from "./botRunner";
import { BOT_LIMITS } from "./constants";
import { BOT_COMMAND_IDS } from "./menuBuilder";
import { evaluateOpeningHours } from "./openingHours";
import { checkCustomerSpamLimit } from "./spamLimiter";
import { processBotTurn } from "./stateMachine";
import type { BotHotelSettings, BotMenuData, BotTurnInput } from "./types";

function makeHotel(overrides: Partial<BotHotelSettings> = {}): BotHotelSettings {
  return {
    id: "hotel-safeguards",
    name: "Royal Oasis Hotel",
    currency: "PKR",
    default_language: "en",
    timezone: "Asia/Karachi",
    open_hours: {
      monday: { open: "09:00", close: "22:00", closed: false },
      tuesday: { open: "09:00", close: "22:00", closed: false },
      wednesday: { open: "09:00", close: "22:00", closed: false },
      thursday: { open: "09:00", close: "22:00", closed: false },
      friday: { open: "14:00", close: "23:00", closed: false },
      saturday: { open: "09:00", close: "22:00", closed: true },
      sunday: { open: "10:00", close: "21:00", closed: false },
    },
    bot_welcome_en: "Welcome to Royal Oasis Hotel!",
    bot_welcome_ar: "مرحباً بكم في فندق رويال أواسيس!",
    bot_welcome_ur: "Royal Oasis Hotel mein khushamdeed!",
    ...overrides,
  };
}

function makeMenu(): BotMenuData {
  return {
    categories: [
      {
        id: "cat-main",
        sort_order: 1,
        translations: [
          { language: "en", name: "Mains", description: "Main dishes", aliases: [] },
          { language: "ar", name: "الأطباق الرئيسية", description: "أطباق شهية", aliases: [] },
          { language: "ur-Latn", name: "Khanay", description: "Lazeez dishes", aliases: [] },
        ],
      },
    ],
    items: [
      {
        id: "item-biryani",
        category_id: "cat-main",
        sort_order: 1,
        price: 85000,
        is_available: true,
        translations: [
          {
            language: "en",
            name: "Chicken Biryani",
            description: "Spiced basmati rice",
            aliases: ["biryani"],
          },
          {
            language: "ar",
            name: "برياني دجاج",
            description: "أرز بسمتي متبل",
            aliases: ["برياني"],
          },
          {
            language: "ur-Latn",
            name: "Chicken Biryani",
            description: "Masaledar chawal",
            aliases: ["biryani"],
          },
        ],
      },
    ],
  };
}

function makeInput(overrides: Partial<BotTurnInput> = {}): BotTurnInput {
  return {
    customer: {
      id: "cust-1",
      language: "en",
      last_address: null,
    },
    conversation: {
      state: "MENU",
      cart_json: null,
      context_json: { languageSelected: true, menuView: "categories" },
      human_until: null,
      updated_at: new Date("2026-06-15T10:00:00.000Z"),
    },
    hotel: makeHotel(),
    menu: makeMenu(),
    inbound: {
      waMessageId: `wamid.${crypto.randomUUID()}`,
      type: "text",
      text: "hi",
    },
    // Monday 2026-06-15 10:00 UTC = 15:00 Asia/Karachi (open!)
    now: new Date("2026-06-15T10:00:00.000Z"),
    ...overrides,
  };
}

describe("Step 4.6 Bot Safeguards", () => {
  const redisKeysToDelete: string[] = [];

  beforeEach(async () => {
    if (redis.status === "wait") {
      await redis.connect();
    }
  });

  afterAll(async () => {
    if (redisKeysToDelete.length > 0 && redis.status === "ready") {
      await redis.del(...redisKeysToDelete);
    }
  });

  describe("Opening hours & timezones", () => {
    it("evaluates open/closed status accurately across different timezones for the same UTC instant", () => {
      // 2026-06-15 (Monday) 10:00 UTC:
      // - Asia/Karachi (UTC+5) is 15:00 -> OPEN (09:00-22:00)
      // - America/New_York (UTC-4 EDT) is 06:00 -> CLOSED (opens today at 09:00)
      const instant = new Date("2026-06-15T10:00:00.000Z");
      const openHours = makeHotel().open_hours;

      const karachi = evaluateOpeningHours(openHours, "Asia/Karachi", instant);
      expect(karachi.isOpen).toBe(true);

      const newYork = evaluateOpeningHours(openHours, "America/New_York", instant);
      expect(newYork.isOpen).toBe(false);
      expect(newYork.nextOpening).toEqual({
        dayKey: "monday",
        openTime: "09:00",
        isToday: true,
      });
    });

    it("replies with localized hours & next opening day skipping closed days (Saturday closed -> Sunday)", () => {
      // Saturday 2026-06-20 12:00 Asia/Karachi = 07:00 UTC (Saturday is closed: true)
      const saturdayNoonKarachi = new Date("2026-06-20T07:00:00.000Z");

      const enResult = processBotTurn(
        makeInput({
          now: saturdayNoonKarachi,
          inbound: { waMessageId: "wamid.closed.en", type: "text", text: "1 chicken biryani" },
        })
      );
      expect(enResult.outboundActions).toHaveLength(1);
      expect(enResult.outboundActions[0]?.type).toBe("send_text");
      if (enResult.outboundActions[0]?.type === "send_text") {
        expect(enResult.outboundActions[0].body).toContain("currently closed");
        expect(enResult.outboundActions[0].body).toContain("Sunday");
        expect(enResult.outboundActions[0].body).toContain("10:00");
        expect(enResult.outboundActions[0].body).toContain("Saturday: Closed");
      }
      // Must NOT add biryani to cart while closed
      expect(enResult.nextCart).toBeNull();

      // Arabic closed reply
      const arResult = processBotTurn(
        makeInput({
          now: saturdayNoonKarachi,
          customer: { id: "cust-ar", language: "ar" },
          inbound: { waMessageId: "wamid.closed.ar", type: "text", text: "برياني" },
        })
      );
      if (arResult.outboundActions[0]?.type === "send_text") {
        expect(arResult.outboundActions[0].body).toContain("مغلق حالياً");
        expect(arResult.outboundActions[0].body).toContain("الأحد");
        expect(arResult.outboundActions[0].body).toContain("10:00");
      }

      // Roman Urdu closed reply
      const urResult = processBotTurn(
        makeInput({
          now: saturdayNoonKarachi,
          customer: { id: "cust-ur", language: "ur-Latn" },
          inbound: { waMessageId: "wamid.closed.ur", type: "text", text: "biryani" },
        })
      );
      if (urResult.outboundActions[0]?.type === "send_text") {
        expect(urResult.outboundActions[0].body).toContain("band hai");
        expect(urResult.outboundActions[0].body).toContain("Itwar (Sunday)");
        expect(urResult.outboundActions[0].body).toContain("10:00");
      }
    });

    it("handles overnight shifts properly across midnight", () => {
      const hotel = makeHotel({
        timezone: "UTC",
        open_hours: {
          monday: { open: "18:00", close: "02:00", closed: false },
          tuesday: { open: "18:00", close: "02:00", closed: false },
        },
      });

      // Tuesday 01:30 UTC is still within Monday's 18:00 -> 02:00 shift
      const openCarryover = evaluateOpeningHours(
        hotel.open_hours,
        "UTC",
        new Date("2026-06-16T01:30:00.000Z")
      );
      expect(openCarryover.isOpen).toBe(true);

      // Tuesday 03:00 UTC is closed; opens later Tuesday at 18:00
      const closedAfter = evaluateOpeningHours(
        hotel.open_hours,
        "UTC",
        new Date("2026-06-16T03:00:00.000Z")
      );
      expect(closedAfter.isOpen).toBe(false);
      expect(closedAfter.nextOpening).toEqual({
        dayKey: "tuesday",
        openTime: "18:00",
        isToday: true,
      });
    });
  });

  describe("Human takeover & expiry", () => {
    it("Talk to agent sets HUMAN state and human_until = now + 2 hours", () => {
      const now = new Date("2026-06-15T10:00:00.000Z");
      const res = processBotTurn(
        makeInput({
          now,
          inbound: {
            waMessageId: "wamid.agent",
            type: "interactive",
            interactive: {
              kind: "button_reply",
              id: BOT_COMMAND_IDS.CMD_AGENT,
              title: "Talk to agent",
            },
          },
        })
      );

      expect(res.nextState).toBe("HUMAN");
      expect(res.setHumanUntil?.getTime()).toBe(
        now.getTime() + BOT_LIMITS.HUMAN_HANDOFF_DURATION_MS
      );
      expect(res.outboundActions).toHaveLength(1);
      expect(res.outboundActions[0]?.type).toBe("send_text");
    });

    it("stays completely silent while human_until is in the future", () => {
      const now = new Date("2026-06-15T10:30:00.000Z");
      const res = processBotTurn(
        makeInput({
          now,
          conversation: {
            state: "HUMAN",
            cart_json: null,
            context_json: { languageSelected: true },
            human_until: new Date("2026-06-15T12:00:00.000Z"),
            updated_at: new Date("2026-06-15T10:00:00.000Z"),
          },
          inbound: {
            waMessageId: "wamid.silent",
            type: "text",
            text: "Hello, anyone there?",
          },
        })
      );

      expect(res.nextState).toBe("HUMAN");
      expect(res.outboundActions).toEqual([]);
      expect(res.markReadWaMessageId).toBeUndefined();
    });

    it("allows returning from HUMAN using 'menu' or 'bot' (and Arabic 'بوت') and clears human_until", () => {
      const now = new Date("2026-06-15T10:30:00.000Z");
      const activeHumanConv = {
        state: "HUMAN",
        cart_json: null,
        context_json: { languageSelected: true },
        human_until: new Date("2026-06-15T12:00:00.000Z"),
        updated_at: new Date("2026-06-15T10:00:00.000Z"),
      };

      for (const word of ["menu", "bot", "بوت"]) {
        const res = processBotTurn(
          makeInput({
            now,
            conversation: activeHumanConv,
            inbound: { waMessageId: `wamid.return.${word}`, type: "text", text: word },
          })
        );
        expect(res.nextState).toBe("MENU");
        expect(res.setHumanUntil).toBeNull();
        expect(res.outboundActions[0]?.type).toBe("send_list");
      }
    });

    it("automatically resumes bot flow and clears human_until once human_until has passed", () => {
      const now = new Date("2026-06-15T12:05:00.000Z");
      const res = processBotTurn(
        makeInput({
          now,
          conversation: {
            state: "HUMAN",
            cart_json: null,
            context_json: { languageSelected: true },
            human_until: new Date("2026-06-15T12:00:00.000Z"),
            updated_at: new Date("2026-06-15T10:00:00.000Z"),
          },
          inbound: {
            waMessageId: "wamid.expired.order",
            type: "text",
            text: "1 chicken biryani",
          },
        })
      );

      expect(res.setHumanUntil).toBeNull();
      expect(res.nextState).toBe("CART");
      expect(res.nextCart).toEqual({ items: [{ menuItemId: "item-biryani", qty: 1 }] });
      expect(res.outboundActions.length).toBeGreaterThan(0);
    });
  });

  describe("Idle conversation reset", () => {
    it("resets stale in-progress cart/order after idle timeout with a short note", () => {
      const now = new Date("2026-06-15T11:30:00.000Z");
      const staleUpdatedAt = new Date(now.getTime() - BOT_LIMITS.IDLE_RESET_MS - 60_000);

      const res = processBotTurn(
        makeInput({
          now,
          conversation: {
            state: "ADDRESS",
            cart_json: { items: [{ menuItemId: "item-biryani", qty: 2 }] },
            context_json: { languageSelected: true, orderType: "delivery" },
            human_until: null,
            updated_at: staleUpdatedAt,
          },
          inbound: {
            waMessageId: "wamid.idle",
            type: "text",
            text: "hi",
          },
        })
      );

      expect(res.nextState).toBe("MENU");
      expect(res.nextCart).toBeNull();
      expect(res.outboundActions[0]?.type).toBe("send_text");
      if (res.outboundActions[0]?.type === "send_text") {
        expect(res.outboundActions[0].body).toContain("expired due to inactivity");
      }
      expect(res.outboundActions[1]?.type).toBe("send_list");
    });

    it("does NOT delete carts or reset CONFIRMED orders even when updated_at is very old", () => {
      const now = new Date("2026-06-15T15:00:00.000Z");
      const oldConfirmedAt = new Date(now.getTime() - 10 * 60 * 60 * 1000);
      const preservedCart = { items: [{ menuItemId: "item-biryani", qty: 1 }] };

      const res = processBotTurn(
        makeInput({
          now,
          conversation: {
            state: "CONFIRMED",
            cart_json: preservedCart,
            context_json: {
              languageSelected: true,
              lastOrderId: "order-1",
              lastOrderNumber: "ORD-0001",
            },
            human_until: null,
            updated_at: oldConfirmedAt,
          },
          lastOrder: {
            id: "order-1",
            number: "ORD-0001",
            status: "ACCEPTED",
          },
          inbound: {
            waMessageId: "wamid.confirmed.old",
            type: "text",
            text: "status?",
          },
        })
      );

      expect(res.nextState).toBe("CONFIRMED");
      expect(res.nextCart).toEqual(preservedCart);
    });
  });

  describe("Per-customer spam limit in Redis", () => {
    it("allows up to maxPerMin messages, sends ONE notice on exceeding, blocks silently, and isolates by customer", async () => {
      const restId = `spam-rest-${crypto.randomUUID()}`;
      const custA = `spam-custA-${crypto.randomUUID()}`;
      const custB = `spam-custB-${crypto.randomUUID()}`;
      redisKeysToDelete.push(
        `wa:bot:spam:count:${restId}:${custA}`,
        `wa:bot:spam:block:${restId}:${custA}`,
        `wa:bot:spam:count:${restId}:${custB}`,
        `wa:bot:spam:block:${restId}:${custB}`
      );

      // Simulate 20 allowed messages -> 21st triggers newly_blocked -> 22nd triggers blocked_silent
      for (let i = 1; i <= 20; i += 1) {
        const res = await checkCustomerSpamLimit(redis, restId, custA, 20, 10);
        expect(res.status).toBe("allowed");
      }

      const exceeded = await checkCustomerSpamLimit(redis, restId, custA, 20, 10);
      expect(exceeded.status).toBe("newly_blocked");

      const silent1 = await checkCustomerSpamLimit(redis, restId, custA, 20, 10);
      expect(silent1.status).toBe("blocked_silent");

      const silent2 = await checkCustomerSpamLimit(redis, restId, custA, 20, 10);
      expect(silent2.status).toBe("blocked_silent");

      // Customer B in the same restaurant is completely unaffected
      const custBRes = await checkCustomerSpamLimit(redis, restId, custB, 20, 10);
      expect(custBRes.status).toBe("allowed");
    });

    it("enforces spam blocking in handleInboundMessage and sends exactly one notice before going silent", async () => {
      const restId = `runner-rest-${crypto.randomUUID()}`;
      const custId = `runner-cust-${crypto.randomUUID()}`;
      redisKeysToDelete.push(
        `wa:bot:spam:count:${restId}:${custId}`,
        `wa:bot:spam:block:${restId}:${custId}`
      );

      const sentTexts: string[] = [];
      const fakeClient: IWhatsappClient = {
        sendText: vi.fn(async (input) => {
          sentTexts.push(input.body);
          return { status: "sent" as const, waMessageId: `wamid.t.${sentTexts.length}` };
        }),
        sendButtons: vi.fn(async () => ({ status: "sent" as const, waMessageId: "wamid.b" })),
        sendList: vi.fn(async () => ({ status: "sent" as const, waMessageId: "wamid.l" })),
        markAsRead: vi.fn(async () => ({ success: true })),
        downloadMedia: vi.fn(),
      };

      const saveTurnSpy = vi.fn(async (input) => ({
        id: "conv-1",
        restaurant_id: restId,
        customer_id: custId,
        state: input.state,
        cart_json: input.cart,
        context_json: input.context,
        human_until: input.humanUntil ?? null,
        updated_at: new Date(),
      }));

      const fakeBotRepo = {
        findCustomerForBot: vi.fn(async () => ({
          id: custId,
          restaurant_id: restId,
          phone: "+923001112233",
          language: "en",
          last_address: null,
          last_inbound_at: new Date(),
        })),
        findConversationForBot: vi.fn(async () => ({
          id: "conv-1",
          restaurant_id: restId,
          customer_id: custId,
          state: "MENU",
          cart_json: null,
          context_json: { languageSelected: true, menuView: "categories" },
          human_until: null,
          updated_at: new Date(),
        })),
        getHotelSettingsForBot: vi.fn(async () => makeHotel({ id: restId, open_hours: undefined })),
        getMenuForBot: vi.fn(async () => makeMenu()),
        saveConversationTurn: saveTurnSpy,
      };

      const fakeWaRepo = {
        findWhatsappCredentialsByRestaurantId: vi.fn(async () => null),
      };

      const runTurn = (idx: number) =>
        handleInboundMessage(
          {
            restaurantId: restId,
            customerId: custId,
            messageId: `msg-${idx}`,
            waMessageId: `wamid.spam.${idx}`,
            phoneNumberId: "pn-1",
            messageType: "text",
            body: "1 chicken biryani",
            receivedAt: new Date().toISOString(),
          },
          {
            // Fake typed subsets for unit test isolation
            botRepo: fakeBotRepo as never,
            waRepo: fakeWaRepo as never,
            whatsappClient: fakeClient,
            dispatchAction: createDirectClientDispatcher(fakeClient, {
              phoneNumberId: "pn-1",
              accessToken: "fake-token",
            }),
            spamRedis: redis,
            spamMaxPerMin: 3,
            spamBlockMinutes: 10,
          }
        );

      // First 3 messages pass
      for (let i = 1; i <= 3; i += 1) {
        const res = await runTurn(i);
        expect(res).not.toBeNull();
      }
      expect(saveTurnSpy).toHaveBeenCalledTimes(3);

      // 4th message exceeds threshold -> sends 1 spam notice and stops
      const res4 = await runTurn(4);
      expect(res4).toBeNull();
      expect(sentTexts.some((b) => b.includes("too many messages"))).toBe(true);
      const noticeCountAfter4 = sentTexts.filter((b) => b.includes("too many messages")).length;
      expect(noticeCountAfter4).toBe(1);

      // 5th & 6th messages are ignored silently without any extra notices or turns
      expect(await runTurn(5)).toBeNull();
      expect(await runTurn(6)).toBeNull();
      expect(saveTurnSpy).toHaveBeenCalledTimes(3);
      expect(sentTexts.filter((b) => b.includes("too many messages"))).toHaveLength(1);
    });
  });
});
