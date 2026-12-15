import crypto from "crypto";
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { systemPrisma as prisma } from "../config/prisma";
import type {
  IWhatsappClient,
  SendButtonsInput,
  SendListInput,
  SendTextInput,
} from "../whatsapp/client.interface";
import { WHATSAPP_LIMITS } from "../whatsapp/constants";
import { encryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { createDirectClientDispatcher, handleInboundMessage } from "./botRunner";
import { BOT_COMMAND_IDS } from "./menuBuilder";
import { processBotTurn } from "./stateMachine";
import type { BotHotelSettings, BotMenuData, BotTurnInput } from "./types";

interface RecordedCalls {
  texts: SendTextInput[];
  buttons: SendButtonsInput[];
  lists: SendListInput[];
  markedRead: string[];
}

function createFakeWhatsappClient(): { client: IWhatsappClient; calls: RecordedCalls } {
  const calls: RecordedCalls = {
    texts: [],
    buttons: [],
    lists: [],
    markedRead: [],
  };

  const client: IWhatsappClient = {
    sendText: vi.fn(async (input: SendTextInput) => {
      calls.texts.push(input);
      return { status: "sent" as const, waMessageId: `wamid.fake.text.${calls.texts.length}` };
    }),
    sendButtons: vi.fn(async (input: SendButtonsInput) => {
      calls.buttons.push(input);
      return { status: "sent" as const, waMessageId: `wamid.fake.btn.${calls.buttons.length}` };
    }),
    sendList: vi.fn(async (input: SendListInput) => {
      calls.lists.push(input);
      return { status: "sent" as const, waMessageId: `wamid.fake.list.${calls.lists.length}` };
    }),
    markAsRead: vi.fn(async (input) => {
      calls.markedRead.push(input.waMessageId);
      return { success: true };
    }),
    downloadMedia: vi.fn(),
  };

  return { client, calls };
}

function makeSampleHotel(overrides: Partial<BotHotelSettings> = {}): BotHotelSettings {
  return {
    id: "hotel-1",
    name: "Grand Continental",
    currency: "PKR",
    default_language: "en",
    payment_account: "Meezan Bank 1234",
    bot_welcome_en: "Custom EN Welcome to Grand Continental!",
    bot_welcome_ar: "مرحباً بكم في جراند كونتيننتال!",
    bot_welcome_ur: "Grand Continental mein khushamdeed!",
    bot_payment_en: null,
    bot_payment_ar: null,
    bot_payment_ur: null,
    ...overrides,
  };
}

function makeSampleMenu(): BotMenuData {
  return {
    categories: [
      {
        id: "cat-1",
        sort_order: 1,
        translations: [
          { language: "en", name: "Main Course", description: "Signature dishes", aliases: [] },
          { language: "ar", name: "الأطباق الرئيسية", description: "أطباق مميزة", aliases: [] },
          { language: "ur-Latn", name: "Khaas Khanay", description: "Lazeez salan", aliases: [] },
        ],
      },
      {
        id: "cat-2",
        sort_order: 2,
        translations: [
          { language: "en", name: "English Only Cat", description: "No Arabic row", aliases: [] },
        ],
      },
    ],
    items: [
      {
        id: "item-1",
        category_id: "cat-1",
        price: 58000,
        is_available: true,
        sort_order: 1,
        translations: [
          { language: "en", name: "Chicken Biryani", description: "Spiced basmati rice", aliases: [] },
          { language: "ar", name: "برياني دجاج", description: "أرز بسمتي متبل", aliases: [] },
          { language: "ur-Latn", name: "Chicken Biryani", description: "Zafrani chawal", aliases: [] },
        ],
      },
      {
        id: "item-2",
        category_id: "cat-1",
        price: 95000,
        is_available: false, // Unavailable item MUST be hidden
        sort_order: 2,
        translations: [
          { language: "en", name: "Sold Out Karahi", description: "Unavailable dish", aliases: [] },
          { language: "ar", name: "كراهي غير متوفر", description: "غير متوفر", aliases: [] },
        ],
      },
      {
        id: "item-3",
        category_id: "cat-1",
        price: 35000,
        is_available: true,
        sort_order: 3,
        translations: [
          // English-only item to test fallback when customer language is Arabic or Roman Urdu
          { language: "en", name: "Corn Soup", description: "Hot chicken broth", aliases: [] },
        ],
      },
    ],
  };
}

async function runStateTurnWithFakeClient(
  turnInput: BotTurnInput,
  client: IWhatsappClient
) {
  const step = processBotTurn(turnInput);
  if (step.markReadWaMessageId) {
    await client.markAsRead({
      phoneNumberId: "phone-num-1",
      accessToken: "fake-token",
      waMessageId: step.markReadWaMessageId,
    });
  }
  const dispatch = createDirectClientDispatcher(client, {
    phoneNumberId: "phone-num-1",
    accessToken: "fake-token",
  });
  for (const action of step.outboundActions) {
    await dispatch(action, {
      restaurantId: turnInput.hotel.id,
      customerId: turnInput.customer.id,
      customerPhone: "+923001234567",
      lastInboundAt: new Date(),
    });
  }
  return step;
}

describe("Bot State Machine & Menu Navigation (Step 4.3)", () => {
  describe("Language selection & switching", () => {
    it("asks new customer for language with 3 reply buttons and marks inbound as read", async () => {
      const { client, calls } = createFakeWhatsappClient();

      const step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: null, // First message of a new customer
          hotel: makeSampleHotel(),
          menu: makeSampleMenu(),
          inbound: { waMessageId: "wamid.1", type: "text", text: "Hi" },
        },
        client
      );

      expect(step.nextState).toBe("LANGUAGE");
      expect(calls.markedRead).toEqual(["wamid.1"]);
      expect(calls.buttons).toHaveLength(1);
      expect(calls.buttons[0].buttons).toEqual([
        { id: BOT_COMMAND_IDS.LANG_EN, title: "English" },
        { id: BOT_COMMAND_IDS.LANG_UR, title: "Roman Urdu" },
        { id: BOT_COMMAND_IDS.LANG_AR, title: "العربية" },
      ]);
    });

    it("saves chosen language, sends hotel welcome override (with catalog fallback), and shows menu categories", async () => {
      const { client, calls } = createFakeWhatsappClient();

      const step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: {
            state: "LANGUAGE",
            cart_json: null,
            context_json: { languageSelected: false },
            human_until: null,
          },
          hotel: makeSampleHotel(),
          menu: makeSampleMenu(),
          inbound: {
            waMessageId: "wamid.2",
            type: "interactive",
            interactive: { kind: "button_reply", id: BOT_COMMAND_IDS.LANG_UR, title: "Roman Urdu" },
          },
        },
        client
      );

      expect(step.updateCustomerLanguage).toBe("ur-Latn");
      expect(step.nextState).toBe("MENU");
      expect(calls.texts[0].body).toBe("Grand Continental mein khushamdeed!");
      expect(calls.lists).toHaveLength(1);
      expect(calls.lists[0].sections[0].rows.map((r) => r.title)).toEqual([
        "Khaas Khanay",
        "English Only Cat",
      ]);

      // Without hotel welcome override, falls back to default catalog
      const { client: client2, calls: calls2 } = createFakeWhatsappClient();
      await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: {
            state: "LANGUAGE",
            cart_json: null,
            context_json: { languageSelected: false },
            human_until: null,
          },
          hotel: makeSampleHotel({ bot_welcome_ar: null }),
          menu: makeSampleMenu(),
          inbound: {
            waMessageId: "wamid.3",
            type: "interactive",
            interactive: { kind: "button_reply", id: BOT_COMMAND_IDS.LANG_AR, title: "العربية" },
          },
        },
        client2
      );
      expect(calls2.texts[0].body).toContain("مرحباً بكم في Grand Continental");
    });

    it("allows changing language at any time via 'language' in en, ur-Latn, or ar", async () => {
      for (const word of ["language", "zaban", "اللغة"]) {
        const { client, calls } = createFakeWhatsappClient();
        const step = await runStateTurnWithFakeClient(
          {
            customer: { id: "c1", language: "en" },
            conversation: {
              state: "MENU",
              cart_json: null,
              context_json: { languageSelected: true, menuView: "categories" },
              human_until: null,
            },
            hotel: makeSampleHotel(),
            menu: makeSampleMenu(),
            inbound: { waMessageId: `wamid.lang.${word}`, type: "text", text: word },
          },
          client
        );

        expect(step.nextState).toBe("LANGUAGE");
        expect(calls.buttons).toHaveLength(1);
        expect(calls.buttons[0].buttons).toHaveLength(3);
      }
    });
  });

  describe("Menu display, fallback to English, unavailable items, and pagination", () => {
    it("hides unavailable items, falls back to English for missing translations, and formats prices with Intl", async () => {
      const { client, calls } = createFakeWhatsappClient();

      const step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "ar" },
          conversation: {
            state: "MENU",
            cart_json: null,
            context_json: { languageSelected: true, menuView: "categories" },
            human_until: null,
          },
          hotel: makeSampleHotel(),
          menu: makeSampleMenu(),
          inbound: {
            waMessageId: "wamid.cat",
            type: "interactive",
            interactive: {
              kind: "list_reply",
              id: `${BOT_COMMAND_IDS.CAT_PREFIX}cat-1`,
              title: "الأطباق الرئيسية",
            },
          },
        },
        client
      );

      expect(step.nextState).toBe("MENU");
      expect(step.nextContext.selectedCategoryId).toBe("cat-1");
      expect(calls.lists).toHaveLength(1);

      const itemRows = calls.lists[0].sections[0].rows;
      // item-2 is unavailable so only item-1 and item-3 appear
      expect(itemRows).toHaveLength(2);
      expect(itemRows[0].title).toBe("برياني دجاج");
      expect(itemRows[0].description).toContain("Rs");
      expect(itemRows[0].description).toContain("580");
      // item-3 has no Arabic translation so it falls back to English
      expect(itemRows[1].title).toBe("Corn Soup");
      expect(itemRows[1].description).toContain("350");

      // Options section includes All categories, Cancel, Talk to agent
      const optionIds = calls.lists[0].sections[1].rows.map((r) => r.id);
      expect(optionIds).toEqual([
        BOT_COMMAND_IDS.CMD_CATEGORIES,
        BOT_COMMAND_IDS.CMD_CANCEL,
        BOT_COMMAND_IDS.CMD_AGENT,
      ]);
    });

    it("paginates category items with a 'Next page' row while staying within Meta's 10-row limit", async () => {
      const { client, calls } = createFakeWhatsappClient();
      const manyItemsMenu: BotMenuData = {
        categories: [
          {
            id: "cat-big",
            sort_order: 1,
            translations: [{ language: "en", name: "Big Category", description: null, aliases: [] }],
          },
        ],
        items: Array.from({ length: 9 }, (_, i) => ({
          id: `it-${i + 1}`,
          category_id: "cat-big",
          price: (i + 1) * 10000,
          is_available: true,
          sort_order: i + 1,
          translations: [
            { language: "en", name: `Dish ${i + 1}`, description: `Desc ${i + 1}`, aliases: [] },
          ],
        })),
      };

      // Page 1: 6 items + Next page + 3 options = 10 total rows
      const page1Step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: {
            state: "MENU",
            cart_json: null,
            context_json: { languageSelected: true, menuView: "categories" },
            human_until: null,
          },
          hotel: makeSampleHotel(),
          menu: manyItemsMenu,
          inbound: {
            waMessageId: "wamid.p1",
            type: "interactive",
            interactive: {
              kind: "list_reply",
              id: `${BOT_COMMAND_IDS.CAT_PREFIX}cat-big`,
              title: "Big Category",
            },
          },
        },
        client
      );

      expect(page1Step.nextContext.itemPageOffset).toBe(0);
      const page1Sections = calls.lists[0].sections;
      const page1TotalRows = page1Sections.reduce((acc, s) => acc + s.rows.length, 0);
      expect(page1TotalRows).toBe(WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL);
      const nextRow = page1Sections[0].rows[page1Sections[0].rows.length - 1];
      expect(nextRow.id).toBe(`${BOT_COMMAND_IDS.PAGE_ITEM_PREFIX}cat-big:6`);
      expect(nextRow.title).toBe("Next page");

      // Page 2: remaining 3 items + 3 options = 6 total rows (no Next page)
      const { client: client2, calls: calls2 } = createFakeWhatsappClient();
      const page2Step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: {
            state: "MENU",
            cart_json: null,
            context_json: page1Step.nextContext,
            human_until: null,
          },
          hotel: makeSampleHotel(),
          menu: manyItemsMenu,
          inbound: {
            waMessageId: "wamid.p2",
            type: "interactive",
            interactive: {
              kind: "list_reply",
              id: nextRow.id,
              title: "Next page",
            },
          },
        },
        client2
      );

      expect(page2Step.nextContext.itemPageOffset).toBe(6);
      expect(calls2.lists[0].sections[0].rows.map((r) => r.title)).toEqual([
        "Dish 7",
        "Dish 8",
        "Dish 9",
      ]);
    });
  });

  describe("Multilingual commands & unexpected input handling", () => {
    it("handles 'menu', 'cancel', and 'talk to agent' commands in en, ar, and ur-Latn", async () => {
      const hotel = makeSampleHotel();
      const menu = makeSampleMenu();

      // Menu command in all 3 languages from CART state
      for (const [lang, word] of [
        ["en", "menu"],
        ["ur-Latn", "fehrist"],
        ["ar", "القائمة"],
      ] as const) {
        const { client, calls } = createFakeWhatsappClient();
        const step = await runStateTurnWithFakeClient(
          {
            customer: { id: "c1", language: lang },
            conversation: {
              state: "CART",
              cart_json: { items: [] },
              context_json: { languageSelected: true },
              human_until: null,
            },
            hotel,
            menu,
            inbound: { waMessageId: `wamid.menu.${lang}`, type: "text", text: word },
          },
          client
        );
        expect(step.nextState).toBe("MENU");
        expect(calls.lists).toHaveLength(1);
      }

      // Cancel command in all 3 languages resets conversation
      for (const [lang, word] of [
        ["en", "cancel"],
        ["ur-Latn", "khatam"],
        ["ar", "إلغاء"],
      ] as const) {
        const { client, calls } = createFakeWhatsappClient();
        const step = await runStateTurnWithFakeClient(
          {
            customer: { id: "c1", language: lang },
            conversation: {
              state: "ORDER_TYPE",
              cart_json: { items: [{ id: "item-1", qty: 2 }] },
              context_json: { languageSelected: true, selectedCategoryId: "cat-1" },
              human_until: null,
            },
            hotel,
            menu,
            inbound: { waMessageId: `wamid.cancel.${lang}`, type: "text", text: word },
          },
          client
        );
        expect(step.nextState).toBe("MENU");
        expect(step.nextCart).toBeNull();
        expect(calls.texts).toHaveLength(1);
        expect(calls.lists).toHaveLength(1);
      }

      // Talk to agent command in all 3 languages moves to HUMAN & sets human_until
      for (const [lang, word] of [
        ["en", "agent"],
        ["ur-Latn", "numainda"],
        ["ar", "موظف"],
      ] as const) {
        const { client, calls } = createFakeWhatsappClient();
        const step = await runStateTurnWithFakeClient(
          {
            customer: { id: "c1", language: lang },
            conversation: {
              state: "MENU",
              cart_json: null,
              context_json: { languageSelected: true },
              human_until: null,
            },
            hotel,
            menu,
            inbound: { waMessageId: `wamid.agent.${lang}`, type: "text", text: word },
          },
          client
        );
        expect(step.nextState).toBe("HUMAN");
        expect(step.setHumanUntil).toBeInstanceOf(Date);
        expect(calls.texts).toHaveLength(1);
      }
    });

    it("replies with short help message and repeats last question on unexpected input", async () => {
      const { client, calls } = createFakeWhatsappClient();

      const step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: {
            state: "MENU",
            cart_json: null,
            context_json: {
              languageSelected: true,
              menuView: "items",
              selectedCategoryId: "cat-1",
              itemPageOffset: 0,
            },
            human_until: null,
          },
          hotel: makeSampleHotel(),
          menu: makeSampleMenu(),
          inbound: { waMessageId: "wamid.bad", type: "text", text: "asdfghjkl??" },
        },
        client
      );

      expect(step.nextState).toBe("MENU");
      expect(calls.texts).toHaveLength(1);
      expect(calls.texts[0].body).toContain("didn't understand");
      expect(calls.lists).toHaveLength(1);
      expect(calls.lists[0].sections[0].rows[0].title).toBe("Chicken Biryani");
    });

    it("ignores unsupported inbound types like stickers without sending messages", async () => {
      const { client, calls } = createFakeWhatsappClient();

      const step = await runStateTurnWithFakeClient(
        {
          customer: { id: "c1", language: "en" },
          conversation: {
            state: "MENU",
            cart_json: null,
            context_json: { languageSelected: true },
            human_until: null,
          },
          hotel: makeSampleHotel(),
          menu: makeSampleMenu(),
          inbound: { waMessageId: "wamid.stk", type: "sticker", text: null },
        },
        client
      );

      expect(step.outboundActions).toHaveLength(0);
      expect(calls.texts).toHaveLength(0);
      expect(calls.buttons).toHaveLength(0);
      expect(calls.lists).toHaveLength(0);
    });
  });

  describe("BotRunner DB persistence + Fake WhatsApp Client integration", () => {
    const BOT_TEST_HOTEL_ID = "bbbbbbbb-bbbb-4000-8000-000000000001";
    const BOT_TEST_PHONE_ID = `bot_test_wa_${Date.now()}`;
    const createdCustomerIds: string[] = [];

    beforeEach(async () => {
      await prisma.restaurant.upsert({
        where: { id: BOT_TEST_HOTEL_ID },
        create: {
          id: BOT_TEST_HOTEL_ID,
          name: "Bot Runner Test Hotel",
          slug: "bot-runner-test-hotel",
          currency: "PKR",
          timezone: "Asia/Karachi",
          is_active: true,
        },
        update: { is_active: true },
      });

      await prisma.restaurantWhatsapp.upsert({
        where: { restaurant_id: BOT_TEST_HOTEL_ID },
        create: {
          restaurant_id: BOT_TEST_HOTEL_ID,
          phone_number_id: BOT_TEST_PHONE_ID,
          waba_id: "waba_bot_test",
          access_token_enc: encryptWhatsappToken("fake_test_access_token"),
        },
        update: {
          phone_number_id: BOT_TEST_PHONE_ID,
          access_token_enc: encryptWhatsappToken("fake_test_access_token"),
        },
      });

      const catId = "bbbbbbbb-bbbb-4000-8000-000000000010";
      await prisma.menuCategory.upsert({
        where: { id: catId },
        create: {
          id: catId,
          restaurant_id: BOT_TEST_HOTEL_ID,
          sort_order: 1,
        },
        update: {},
      });
      await prisma.menuTranslation.upsert({
        where: {
          restaurant_id_entity_type_entity_id_language: {
            restaurant_id: BOT_TEST_HOTEL_ID,
            entity_type: "category",
            entity_id: catId,
            language: "en",
          },
        },
        create: {
          restaurant_id: BOT_TEST_HOTEL_ID,
          entity_type: "category",
          entity_id: catId,
          language: "en",
          name: "Bot Test Starters",
        },
        update: {},
      });
    });

    afterAll(async () => {
      if (createdCustomerIds.length > 0) {
        await prisma.conversation.deleteMany({
          where: { customer_id: { in: createdCustomerIds } },
        });
        await prisma.customer.deleteMany({
          where: { id: { in: createdCustomerIds } },
        });
      }
      await prisma.menuTranslation.deleteMany({
        where: { restaurant_id: BOT_TEST_HOTEL_ID },
      });
      await prisma.menuCategory.deleteMany({
        where: { restaurant_id: BOT_TEST_HOTEL_ID },
      });
      await prisma.restaurantWhatsapp.deleteMany({
        where: { restaurant_id: BOT_TEST_HOTEL_ID },
      });
      await prisma.restaurant.deleteMany({
        where: { id: BOT_TEST_HOTEL_ID },
      });
    });

    it("persists state in conversations and updates customers.language via BotRunner", async () => {
      const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
      const customer = await prisma.customer.create({
        data: {
          restaurant_id: BOT_TEST_HOTEL_ID,
          phone,
          name: "DB Bot Runner Customer",
          language: "en",
          last_inbound_at: new Date(),
        },
      });
      createdCustomerIds.push(customer.id);

      const { client, calls } = createFakeWhatsappClient();
      const dispatcher = createDirectClientDispatcher(client, {
        phoneNumberId: BOT_TEST_PHONE_ID,
        accessToken: "fake_test_access_token",
      });

      // Turn 1: First message -> asks language
      await handleInboundMessage(
        {
          restaurantId: BOT_TEST_HOTEL_ID,
          customerId: customer.id,
          messageId: crypto.randomUUID(),
          waMessageId: `wamid.db.1.${Date.now()}`,
          phoneNumberId: BOT_TEST_PHONE_ID,
          messageType: "text",
          body: "Salam",
          receivedAt: new Date().toISOString(),
        },
        { whatsappClient: client, dispatchAction: dispatcher }
      );

      let conv = await prisma.conversation.findFirst({
        where: { restaurant_id: BOT_TEST_HOTEL_ID, customer_id: customer.id },
      });
      expect(conv?.state).toBe("LANGUAGE");
      expect(calls.markedRead).toHaveLength(1);
      expect(calls.buttons).toHaveLength(1);

      // Turn 2: Choose Arabic -> updates customers.language to 'ar', moves to MENU
      await handleInboundMessage(
        {
          restaurantId: BOT_TEST_HOTEL_ID,
          customerId: customer.id,
          messageId: crypto.randomUUID(),
          waMessageId: `wamid.db.2.${Date.now()}`,
          phoneNumberId: BOT_TEST_PHONE_ID,
          messageType: "interactive",
          body: JSON.stringify({
            kind: "button_reply",
            id: BOT_COMMAND_IDS.LANG_AR,
            title: "العربية",
          }),
          receivedAt: new Date().toISOString(),
        },
        { whatsappClient: client, dispatchAction: dispatcher }
      );

      const updatedCust = await prisma.customer.findUnique({ where: { id: customer.id } });
      conv = await prisma.conversation.findFirst({
        where: { restaurant_id: BOT_TEST_HOTEL_ID, customer_id: customer.id },
      });

      expect(updatedCust?.language).toBe("ar");
      expect(conv?.state).toBe("MENU");
      expect(calls.texts).toHaveLength(1);
      expect(calls.lists).toHaveLength(1);
    });
  });
});
