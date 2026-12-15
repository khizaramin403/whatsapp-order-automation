import crypto from "crypto";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import app from "../app";
import { env } from "../config/env";
import { systemPrisma as prisma } from "../config/prisma";
import * as whatsappQueue from "../queues/whatsapp.queue";
import { signWhatsappPayload } from "../whatsapp/signature";
import { WHATSAPP_LIMITS } from "../whatsapp/constants";
import {
  buildButtonsPayload,
  buildListPayload,
  buildTextPayload,
} from "../whatsapp/metaClient";
import { createDirectClientDispatcher, handleInboundMessage } from "./botRunner";
import { buildCartSummaryAction, buildQuantityPromptAction } from "./cartBuilder";
import {
  buildAskDeliveryAddressAction,
  buildAskDineInTableAction,
  buildCodConfirmSummaryAction,
  buildOnlineInstructionsAction,
  buildOrderTypePromptAction,
  buildPaymentMethodPromptAction,
  buildReuseAddressPromptAction,
} from "./checkoutBuilder";
import { BotLanguage, t } from "./i18n";
import enCatalog from "./i18n/en.json";
import arCatalog from "./i18n/ar.json";
import urLatnCatalog from "./i18n/ur-Latn.json";
import { buildCategoriesListAction, buildCategoryItemsActions } from "./menuBuilder";
import { detectBotCommand } from "./normalize";
import { processBotTurn } from "./stateMachine";
import type { BotHotelSettings, BotMenuData, BotOutboundAction, BotState } from "./types";
import type { IWhatsappClient } from "../whatsapp/client.interface";

const LANGUAGES: BotLanguage[] = ["en", "ar", "ur-Latn"];

const REPLY_BUTTON_KEYS = [
  "actions.cancel",
  "cart.btnAddMore",
  "cart.btnConfirm",
  "order.btnDelivery",
  "order.btnDineIn",
  "address.btnReuse",
  "address.btnNew",
  "address.btnSkip",
  "payment.btnCod",
  "payment.btnOnline",
  "payment.btnFinalConfirm",
] as const;

const LIST_BUTTON_KEYS = [
  "menu.categoriesButton",
  "menu.itemsButton",
  "cart.editButton",
  "order.candidatesButton",
] as const;

const LIST_SECTION_AND_STATIC_ROW_TITLE_KEYS = [
  "menu.categoriesSection",
  "menu.itemsSection",
  "menu.optionsSection",
  "cart.itemsSection",
  "order.candidatesSection",
  "actions.cancel",
  "actions.talkToAgent",
  "actions.nextPage",
  "actions.backToCategories",
  "cart.clearRow",
  "cart.backRow",
] as const;

const LIST_ROW_DESC_KEYS = [
  "menu.nextPageDesc",
  "menu.nextCategoriesDesc",
  "menu.backToCategoriesDesc",
  "actions.cancelDesc",
  "actions.talkToAgentDesc",
  "cart.clearRowDesc",
  "cart.backRowDesc",
] as const;

function validateActionAgainstMetaLimits(action: BotOutboundAction): void {
  if (action.type === "send_text") {
    const payload = buildTextPayload({ to: "+923001234567", body: action.body });
    expect(Array.from(payload.text.body).length).toBeLessThanOrEqual(
      WHATSAPP_LIMITS.TEXT_BODY_MAX_CHARS
    );
    return;
  }

  if (action.type === "send_buttons") {
    const payload = buildButtonsPayload({
      to: "+923001234567",
      body: action.body,
      buttons: action.buttons,
      headerText: action.headerText,
      footerText: action.footerText,
    });
    const bodyText = (payload.interactive.body as { text: string }).text;
    const buttons = (
      payload.interactive.action as {
        buttons: Array<{ reply: { id: string; title: string } }>;
      }
    ).buttons;
    expect(Array.from(bodyText).length).toBeLessThanOrEqual(
      WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS
    );
    expect(buttons.length).toBeLessThanOrEqual(WHATSAPP_LIMITS.REPLY_BUTTONS_MAX_COUNT);
    for (const b of buttons) {
      expect(Array.from(b.reply.title).length).toBeLessThanOrEqual(
        WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS
      );
      expect(Array.from(b.reply.id).length).toBeLessThanOrEqual(
        WHATSAPP_LIMITS.REPLY_BUTTON_ID_MAX_CHARS
      );
    }
    return;
  }

  const payload = buildListPayload({
    to: "+923001234567",
    body: action.body,
    buttonText: action.buttonText,
    sections: action.sections,
    headerText: action.headerText,
    footerText: action.footerText,
  });
  const bodyText = (payload.interactive.body as { text: string }).text;
  const listAction = payload.interactive.action as {
    button: string;
    sections: Array<{
      title?: string;
      rows: Array<{ id: string; title: string; description?: string }>;
    }>;
  };
  expect(Array.from(bodyText).length).toBeLessThanOrEqual(
    WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS
  );
  expect(Array.from(listAction.button).length).toBeLessThanOrEqual(
    WHATSAPP_LIMITS.LIST_BUTTON_TEXT_MAX_CHARS
  );
  let totalRows = 0;
  for (const section of listAction.sections) {
    if (section.title) {
      expect(Array.from(section.title).length).toBeLessThanOrEqual(
        WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
      );
    }
    for (const row of section.rows) {
      totalRows += 1;
      expect(Array.from(row.id).length).toBeLessThanOrEqual(WHATSAPP_LIMITS.LIST_ROW_ID_MAX_CHARS);
      expect(Array.from(row.title).length).toBeLessThanOrEqual(
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      );
      if (row.description) {
        expect(Array.from(row.description).length).toBeLessThanOrEqual(
          WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
        );
      }
    }
  }
  expect(totalRows).toBeLessThanOrEqual(WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL);
}

describe("Bot i18n Catalog Parity, Meta Limits, Commands & Multi-Tenant Routing", () => {
  it("keeps en, ar, and ur-Latn bot catalogs in exact key parity with non-empty strings", () => {
    const enKeys = Object.keys(enCatalog).sort();
    const arKeys = Object.keys(arCatalog).sort();
    const urKeys = Object.keys(urLatnCatalog).sort();

    expect(arKeys).toEqual(enKeys);
    expect(urKeys).toEqual(enKeys);

    const catalogs = [
      { lang: "en", data: enCatalog as Record<string, string> },
      { lang: "ar", data: arCatalog as Record<string, string> },
      { lang: "ur-Latn", data: urLatnCatalog as Record<string, string> },
    ];

    for (const { data } of catalogs) {
      for (const key of enKeys) {
        const val = data[key];
        expect(typeof val).toBe("string");
        expect(val?.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("ensures every bot catalog string and builder output fits Meta limits across en, ar, and ur-Latn", () => {
    const catalogs: Record<BotLanguage, Record<string, string>> = {
      en: enCatalog,
      ar: arCatalog,
      "ur-Latn": urLatnCatalog,
    };

    for (const lang of LANGUAGES) {
      const cat = catalogs[lang];
      for (const value of Object.values(cat)) {
        expect(value.length).toBeLessThanOrEqual(WHATSAPP_LIMITS.TEXT_BODY_MAX_CHARS);
      }
      for (const key of REPLY_BUTTON_KEYS) {
        expect(cat[key]!.length).toBeLessThanOrEqual(WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS);
      }
      for (const key of LIST_BUTTON_KEYS) {
        expect(cat[key]!.length).toBeLessThanOrEqual(WHATSAPP_LIMITS.LIST_BUTTON_TEXT_MAX_CHARS);
      }
      for (const key of LIST_SECTION_AND_STATIC_ROW_TITLE_KEYS) {
        expect(cat[key]!.length).toBeLessThanOrEqual(WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS);
      }
      for (const key of LIST_ROW_DESC_KEYS) {
        expect(cat[key]!.length).toBeLessThanOrEqual(
          WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
        );
      }
    }

    const hotel: BotHotelSettings = {
      id: "limits-hotel",
      name: "Grand Continental Deluxe Hotel",
      currency: "PKR",
      default_language: "en",
      delivery_fee: 15000,
      minimum_order: 50000,
      delivery_area: "DHA Phase 1 to Phase 8",
      payment_account: "Meezan Bank 0123-4567890",
      payment_instructions: "Send screenshot after IBFT transfer.",
    };

    const categories = Array.from({ length: 12 }, (_, idx) => ({
      id: `cat-${idx + 1}`,
      sort_order: idx + 1,
      translations: [
        {
          language: "en",
          name: `Category Very Long Title #${idx + 1}`,
          description: `Very long category description repeated to test safe Meta truncation cleanly (${idx + 1})`,
          aliases: [],
        },
        {
          language: "ar",
          name: `قسم طويل جداً رقم ${idx + 1} للاختبار`,
          description: `وصف طويل جداً لاختبار حدود واتساب الرسمية للقوائم التفاعلية رقم ${idx + 1}`,
          aliases: [],
        },
        {
          language: "ur-Latn",
          name: `Lambi Category Title #${idx + 1}`,
          description: `Yeh bohat lambi tafseel hai jo WhatsApp ki 72 characters limit check karti hai (${idx + 1})`,
          aliases: [],
        },
      ],
    }));

    const items = Array.from({ length: 12 }, (_, idx) => ({
      id: `item-${idx + 1}`,
      category_id: "cat-1",
      sort_order: idx + 1,
      price: 95000,
      is_available: true,
      translations: [
        {
          language: "en",
          name: `Special Dish Long Name #${idx + 1}`,
          description: `Freshly cooked gourmet platter with extra rice, naan, raita, salad, and chutney (${idx + 1})`,
          aliases: [],
        },
        {
          language: "ar",
          name: `طبق خاص باسم طويل رقم ${idx + 1}`,
          description: `وجبة شهية مطبوخة طازجة مع الأرز والخبز والسلطة والصلصة الخاصة رقم ${idx + 1}`,
          aliases: [],
        },
        {
          language: "ur-Latn",
          name: `Khaas Dish Lamba Naam #${idx + 1}`,
          description: `Taaza tayyar shuda khana chawal naan raita aur chatni ke saath (${idx + 1})`,
          aliases: [],
        },
      ],
    }));

    const cart = { items: [{ menuItemId: "item-1", qty: 2 }] };

    for (const lang of LANGUAGES) {
      const actions: BotOutboundAction[] = [
        buildCategoriesListAction(categories, lang, 0),
        buildCategoriesListAction(categories, lang, 1),
        ...buildCategoryItemsActions({
          categories,
          items,
          categoryId: "cat-1",
          currency: hotel.currency,
          language: lang,
          offset: 0,
        }),
        ...buildCategoryItemsActions({
          categories,
          items,
          categoryId: "cat-1",
          currency: hotel.currency,
          language: lang,
          offset: 1,
        }),
        buildQuantityPromptAction(items[0]!, hotel.currency, lang),
        buildCartSummaryAction(cart, items, hotel.currency, lang),
        buildOrderTypePromptAction(lang),
        buildReuseAddressPromptAction("House 42, Street 7, DHA Phase 5", hotel, 190000, lang),
        buildAskDeliveryAddressAction(hotel, 190000, lang),
        buildAskDineInTableAction(190000, hotel.currency, lang),
        buildPaymentMethodPromptAction(cart, items, hotel, "delivery", lang),
        buildCodConfirmSummaryAction(
          cart,
          items,
          hotel,
          { orderType: "delivery", address: "House 42, Street 7" },
          lang
        ),
        buildOnlineInstructionsAction(hotel, 205000, lang),
        { type: "send_text", body: t(lang, "errors.temporaryFailure") },
      ];

      for (const action of actions) {
        validateActionAgainstMetaLimits(action);
      }
    }
  });

  it("supports changing language at any state while preserving the active cart", () => {
    const hotel: BotHotelSettings = {
      id: "lang-switch-hotel",
      name: "Pearl Inn",
      currency: "PKR",
      default_language: "en",
    };
    const menu: BotMenuData = {
      categories: [
        {
          id: "cat-1",
          sort_order: 1,
          translations: [{ language: "en", name: "BBQ", description: null, aliases: [] }],
        },
      ],
      items: [
        {
          id: "item-1",
          category_id: "cat-1",
          sort_order: 1,
          price: 50000,
          is_available: true,
          translations: [{ language: "en", name: "Tikka", description: null, aliases: [] }],
        },
      ],
    };

    const states: BotState[] = [
      "MENU",
      "CART",
      "ORDER_TYPE",
      "ADDRESS",
      "PAYMENT_METHOD",
      "AWAITING_SCREENSHOT",
      "CONFIRMED",
    ];
    const triggerByLang: Record<BotLanguage, string> = {
      en: "language",
      ar: "تغيير اللغة",
      "ur-Latn": "zaban",
    };
    const activeCart = { items: [{ menuItemId: "item-1", qty: 2 }] };

    for (const lang of LANGUAGES) {
      for (const state of states) {
        const res = processBotTurn({
          customer: { id: "cust-1", language: lang, last_address: "Street 1" },
          conversation: {
            state,
            cart_json: activeCart,
            context_json: { languageSelected: true, orderType: "delivery" },
            human_until: null,
            updated_at: new Date("2026-06-15T10:00:00.000Z"),
          },
          hotel,
          menu,
          inbound: {
            waMessageId: `wamid.lang.${lang}.${state}`,
            type: "text",
            text: triggerByLang[lang],
          },
          now: new Date("2026-06-15T10:05:00.000Z"),
        });

        expect(res.nextState).toBe("LANGUAGE");
        expect(res.nextCart).toEqual(activeCart);
        expect(res.outboundActions[0]?.type).toBe("send_buttons");
      }
    }
  });

  it("recognizes every global command in English, Arabic, and Roman Urdu", () => {
    const cases: Array<[string, string]> = [
      ["language", "language"],
      ["zaban", "language"],
      ["لغة", "language"],
      ["menu", "menu"],
      ["fehrist", "menu"],
      ["القائمة", "menu"],
      ["cancel", "cancel"],
      ["mansookh", "cancel"],
      ["إلغاء", "cancel"],
      ["agent", "agent"],
      ["numainda", "agent"],
      ["موظف", "agent"],
      ["bot", "bot"],
      ["bot wapas", "bot"],
      ["روبوت", "bot"],
    ];

    for (const [text, expected] of cases) {
      expect(detectBotCommand(text)).toBe(expected);
    }
  });
});

describe("Two-Hotel Tenant Isolation via phone_number_id in Webhook + BotRunner", () => {
  const HOTEL_A_ID = "eeeeeeee-1111-4000-8000-000000000001";
  const HOTEL_B_ID = "eeeeeeee-2222-4000-8000-000000000002";
  const PN_A = `pn_iso_a_${Date.now()}`;
  const PN_B = `pn_iso_b_${Date.now()}`;
  const SHARED_CUSTOMER_RAW = "923007778899";
  const SHARED_CUSTOMER_E164 = "+923007778899";

  beforeAll(async () => {
    await prisma.restaurant.createMany({
      data: [
        {
          id: HOTEL_A_ID,
          name: "Iso Hotel Alpha",
          slug: "iso-hotel-alpha",
          currency: "PKR",
          default_language: "en",
          timezone: "Asia/Karachi",
          delivery_fee: 10000,
          is_active: true,
        },
        {
          id: HOTEL_B_ID,
          name: "Iso Hotel Beta",
          slug: "iso-hotel-beta",
          currency: "AED",
          default_language: "ar",
          timezone: "Asia/Dubai",
          delivery_fee: 500,
          is_active: true,
        },
      ],
    });

    await prisma.restaurantWhatsapp.createMany({
      data: [
        {
          restaurant_id: HOTEL_A_ID,
          phone_number_id: PN_A,
          waba_id: "waba_iso_a",
          access_token_enc: "enc_a",
        },
        {
          restaurant_id: HOTEL_B_ID,
          phone_number_id: PN_B,
          waba_id: "waba_iso_b",
          access_token_enc: "enc_b",
        },
      ],
    });

    await prisma.menuCategory.createMany({
      data: [
        { id: "eeeeeeee-cat1-4000-8000-000000000001", restaurant_id: HOTEL_A_ID, sort_order: 1 },
        { id: "eeeeeeee-cat2-4000-8000-000000000002", restaurant_id: HOTEL_B_ID, sort_order: 1 },
      ],
    });

    await prisma.menuItem.createMany({
      data: [
        {
          id: "eeeeeeee-itm1-4000-8000-000000000001",
          restaurant_id: HOTEL_A_ID,
          category_id: "eeeeeeee-cat1-4000-8000-000000000001",
          price: 80000,
          is_available: true,
          sort_order: 1,
        },
        {
          id: "eeeeeeee-itm2-4000-8000-000000000002",
          restaurant_id: HOTEL_B_ID,
          category_id: "eeeeeeee-cat2-4000-8000-000000000002",
          price: 3500,
          is_available: true,
          sort_order: 1,
        },
      ],
    });

    await prisma.menuTranslation.createMany({
      data: [
        {
          restaurant_id: HOTEL_A_ID,
          entity_type: "category",
          entity_id: "eeeeeeee-cat1-4000-8000-000000000001",
          language: "en",
          name: "Alpha Pakistani",
          aliases: [],
        },
        {
          restaurant_id: HOTEL_A_ID,
          entity_type: "item",
          entity_id: "eeeeeeee-itm1-4000-8000-000000000001",
          language: "en",
          name: "Alpha Nihari",
          aliases: ["nihari"],
        },
        {
          restaurant_id: HOTEL_B_ID,
          entity_type: "category",
          entity_id: "eeeeeeee-cat2-4000-8000-000000000002",
          language: "ar",
          name: "مطبخ بيتا",
          aliases: [],
        },
        {
          restaurant_id: HOTEL_B_ID,
          entity_type: "item",
          entity_id: "eeeeeeee-itm2-4000-8000-000000000002",
          language: "ar",
          name: "مندي بيتا",
          aliases: ["mandi"],
        },
        {
          restaurant_id: HOTEL_B_ID,
          entity_type: "item",
          entity_id: "eeeeeeee-itm2-4000-8000-000000000002",
          language: "en",
          name: "Beta Mandi",
          aliases: ["mandi"],
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.message.deleteMany({ where: { restaurant_id: { in: [HOTEL_A_ID, HOTEL_B_ID] } } });
    await prisma.conversation.deleteMany({
      where: { restaurant_id: { in: [HOTEL_A_ID, HOTEL_B_ID] } },
    });
    await prisma.customer.deleteMany({ where: { restaurant_id: { in: [HOTEL_A_ID, HOTEL_B_ID] } } });
    await prisma.menuTranslation.deleteMany({
      where: {
        entity_id: {
          in: [
            "eeeeeeee-cat1-4000-8000-000000000001",
            "eeeeeeee-cat2-4000-8000-000000000002",
            "eeeeeeee-itm1-4000-8000-000000000001",
            "eeeeeeee-itm2-4000-8000-000000000002",
          ],
        },
      },
    });
    await prisma.menuItem.deleteMany({ where: { restaurant_id: { in: [HOTEL_A_ID, HOTEL_B_ID] } } });
    await prisma.menuCategory.deleteMany({
      where: { restaurant_id: { in: [HOTEL_A_ID, HOTEL_B_ID] } },
    });
    await prisma.restaurantWhatsapp.deleteMany({
      where: { restaurant_id: { in: [HOTEL_A_ID, HOTEL_B_ID] } },
    });
    await prisma.restaurant.deleteMany({ where: { id: { in: [HOTEL_A_ID, HOTEL_B_ID] } } });
  });

  it("keeps customers, conversations, and menus completely separated across two hotels with the same customer phone", async () => {
    const enqueued: whatsappQueue.WhatsappInboundJobData[] = [];
    const spy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockImplementation(async (data) => {
      enqueued.push(data);
    });

    const postMsg = async (phoneNumberId: string, body: string) => {
      const payload = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba_shared",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { display_phone_number: "9230000", phone_number_id: phoneNumberId },
                  contacts: [{ profile: { name: "Shared Phone Guest" }, wa_id: SHARED_CUSTOMER_RAW }],
                  messages: [
                    {
                      from: SHARED_CUSTOMER_RAW,
                      id: `wamid.iso.${crypto.randomUUID()}`,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signWhatsappPayload(payload, env.WA_APP_SECRET))
        .send(payload)
        .expect(200);
    };

    await postMsg(PN_A, "1 alpha nihari");
    await postMsg(PN_B, "1 mandi");
    spy.mockRestore();

    expect(enqueued).toHaveLength(2);
    const jobA = enqueued.find((j) => j.restaurantId === HOTEL_A_ID)!;
    const jobB = enqueued.find((j) => j.restaurantId === HOTEL_B_ID)!;
    expect(jobA.customerId).not.toBe(jobB.customerId);

    const custA = await prisma.customer.findUnique({
      where: { restaurant_id_phone: { restaurant_id: HOTEL_A_ID, phone: SHARED_CUSTOMER_E164 } },
    });
    const custB = await prisma.customer.findUnique({
      where: { restaurant_id_phone: { restaurant_id: HOTEL_B_ID, phone: SHARED_CUSTOMER_E164 } },
    });
    expect(custA!.id).toBe(jobA.customerId);
    expect(custB!.id).toBe(jobB.customerId);

    // Pre-mark conversations as language-selected so the direct order line matches right away
    await prisma.conversation.createMany({
      data: [
        {
          restaurant_id: HOTEL_A_ID,
          customer_id: custA!.id,
          state: "MENU",
          context_json: { languageSelected: true, menuView: "categories" },
        },
        {
          restaurant_id: HOTEL_B_ID,
          customer_id: custB!.id,
          state: "MENU",
          context_json: { languageSelected: true, menuView: "categories" },
        },
      ],
    });

    const sentA: string[] = [];
    const sentB: string[] = [];
    const makeClient = (bucket: string[]): IWhatsappClient => ({
      sendText: vi.fn(async (i) => {
        bucket.push(i.body);
        return { status: "sent" as const, waMessageId: `wamid.${crypto.randomUUID()}` };
      }),
      sendButtons: vi.fn(async (i) => {
        bucket.push(i.body);
        return { status: "sent" as const, waMessageId: `wamid.${crypto.randomUUID()}` };
      }),
      sendList: vi.fn(async (i) => {
        bucket.push(i.body);
        return { status: "sent" as const, waMessageId: `wamid.${crypto.randomUUID()}` };
      }),
      markAsRead: vi.fn(async () => ({ success: true })),
      downloadMedia: vi.fn(),
    });

    const clientA = makeClient(sentA);
    const clientB = makeClient(sentB);

    const resA = await handleInboundMessage(jobA, {
      whatsappClient: clientA,
      dispatchAction: createDirectClientDispatcher(clientA, {
        phoneNumberId: PN_A,
        accessToken: "fake-a",
      }),
    });
    const resB = await handleInboundMessage(jobB, {
      whatsappClient: clientB,
      dispatchAction: createDirectClientDispatcher(clientB, {
        phoneNumberId: PN_B,
        accessToken: "fake-b",
      }),
    });

    // Hotel A sees only Alpha Nihari; Hotel B sees only Mandi Beta (zero cross-hotel mixing)
    expect(resA?.nextCart).toEqual({
      items: [{ menuItemId: "eeeeeeee-itm1-4000-8000-000000000001", qty: 1 }],
    });
    expect(resB?.nextCart).toEqual({
      items: [{ menuItemId: "eeeeeeee-itm2-4000-8000-000000000002", qty: 1 }],
    });
    expect(sentA.join("\n")).toContain("Alpha Nihari");
    expect(sentA.join("\n")).not.toContain("Mandi");
    expect(sentB.join("\n")).not.toContain("Alpha Nihari");

    // Asking Hotel A for Hotel B's item matches nothing in Hotel A's menu
    const crossQuery = await handleInboundMessage(
      { ...jobA, messageId: `msg-cross-${Date.now()}`, waMessageId: `wamid.cross.${Date.now()}`, body: "1 mandi" },
      {
        whatsappClient: clientA,
        dispatchAction: createDirectClientDispatcher(clientA, {
          phoneNumberId: PN_A,
          accessToken: "fake-a",
        }),
      }
    );
    expect(crossQuery?.nextCart).toEqual({
      items: [{ menuItemId: "eeeeeeee-itm1-4000-8000-000000000001", qty: 1 }],
    });
  });
});
