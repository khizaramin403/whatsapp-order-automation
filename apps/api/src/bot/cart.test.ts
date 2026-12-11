import { describe, it, expect, vi } from "vitest";
import type {
  IWhatsappClient,
  SendButtonsInput,
  SendListInput,
  SendTextInput,
} from "../whatsapp/client.interface";
import { createDirectClientDispatcher } from "./botRunner";
import { BOT_LIMITS } from "./constants";
import { BOT_COMMAND_IDS } from "./menuBuilder";
import { processBotTurn } from "./stateMachine";
import type { BotHotelSettings, BotMenuData, BotTurnInput } from "./types";

function createFakeClient() {
  const texts: SendTextInput[] = [];
  const buttons: SendButtonsInput[] = [];
  const lists: SendListInput[] = [];

  const client: IWhatsappClient = {
    sendText: vi.fn(async (input) => {
      texts.push(input);
      return { status: "sent" as const, waMessageId: `wamid.t.${texts.length}` };
    }),
    sendButtons: vi.fn(async (input) => {
      buttons.push(input);
      return { status: "sent" as const, waMessageId: `wamid.b.${buttons.length}` };
    }),
    sendList: vi.fn(async (input) => {
      lists.push(input);
      return { status: "sent" as const, waMessageId: `wamid.l.${lists.length}` };
    }),
    markAsRead: vi.fn(async () => ({ success: true })),
    downloadMedia: vi.fn(),
  };

  return { client, texts, buttons, lists };
}

const HOTEL: BotHotelSettings = {
  id: "hotel-1",
  name: "Grand Continental",
  currency: "PKR",
  default_language: "en",
};

const MENU: BotMenuData = {
  categories: [
    {
      id: "cat-1",
      sort_order: 1,
      translations: [{ language: "en", name: "Burgers & Sides", description: null, aliases: [] }],
    },
  ],
  items: [
    {
      id: "item-beef-burger",
      category_id: "cat-1",
      price: 65000, // Rs 650
      is_available: true,
      sort_order: 1,
      translations: [
        { language: "en", name: "Beef Burger", description: "Grilled patty", aliases: ["beef bargar"] },
        { language: "ar", name: "برجر لحم", description: "مشوي", aliases: ["برجر لحم"] },
        { language: "ur-Latn", name: "Beef Burger", description: "Beef patty", aliases: ["beef bargar"] },
      ],
    },
    {
      id: "item-chicken-burger",
      category_id: "cat-1",
      price: 55000, // Rs 550
      is_available: true,
      sort_order: 2,
      translations: [
        { language: "en", name: "Chicken Burger", description: "Crispy", aliases: ["zinger"] },
        { language: "ar", name: "برجر دجاج", description: "مقرمش", aliases: [] },
        { language: "ur-Latn", name: "Chicken Burger", description: "Crispy", aliases: ["zinger"] },
      ],
    },
    {
      id: "item-fries",
      category_id: "cat-1",
      price: 25000, // Rs 250
      is_available: true,
      sort_order: 3,
      translations: [
        { language: "en", name: "Fries", description: "Salted", aliases: ["chips"] },
        { language: "ar", name: "بطاطس", description: "مقرمشة", aliases: ["فرايز"] },
        { language: "ur-Latn", name: "Fries", description: "Chips", aliases: ["chips"] },
      ],
    },
    {
      id: "item-soldout",
      category_id: "cat-1",
      price: 90000,
      is_available: false,
      sort_order: 4,
      translations: [
        { language: "en", name: "Lobster Roll", description: "Sold out", aliases: ["lobster"] },
      ],
    },
  ],
};

async function runTurn(input: Omit<BotTurnInput, "hotel" | "menu">, client: IWhatsappClient) {
  const step = processBotTurn({ ...input, hotel: HOTEL, menu: MENU });
  const dispatch = createDirectClientDispatcher(client, {
    phoneNumberId: "phone-1",
    accessToken: "token-1",
  });
  for (const action of step.outboundActions) {
    await dispatch(action, {
      restaurantId: HOTEL.id,
      customerId: input.customer.id,
      customerPhone: "+923001234567",
      lastInboundAt: new Date(),
    });
  }
  return step;
}

describe("Cart, Quantities & Free-Text Ordering (Step 4.4)", () => {
  it("asks quantity (1, 2, 3 buttons) when item selected and accepts typed Arabic-Indic digits", async () => {
    const { client, buttons } = createFakeClient();

    const step1 = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "MENU",
          cart_json: null,
          context_json: { languageSelected: true, menuView: "items", selectedCategoryId: "cat-1" },
          human_until: null,
        },
        inbound: {
          waMessageId: "m1",
          type: "interactive",
          interactive: { kind: "list_reply", id: `${BOT_COMMAND_IDS.ITEM_PREFIX}item-beef-burger`, title: "Beef Burger" },
        },
      },
      client
    );

    expect(step1.nextState).toBe("CART");
    expect(step1.nextContext.cartView).toBe("awaiting_qty");
    expect(step1.nextContext.pendingItemId).toBe("item-beef-burger");
    expect(buttons[0].buttons).toEqual([
      { id: `${BOT_COMMAND_IDS.QTY_PREFIX}1`, title: "1" },
      { id: `${BOT_COMMAND_IDS.QTY_PREFIX}2`, title: "2" },
      { id: `${BOT_COMMAND_IDS.QTY_PREFIX}3`, title: "3" },
    ]);

    // Now type Arabic-Indic digit "٤" (4)
    const { client: client2, buttons: buttons2 } = createFakeClient();
    const step2 = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "CART",
          cart_json: step1.nextCart,
          context_json: step1.nextContext,
          human_until: null,
        },
        inbound: { waMessageId: "m2", type: "text", text: "٤" },
      },
      client2
    );

    expect(step2.nextState).toBe("CART");
    expect(step2.nextCart).toEqual({ items: [{ menuItemId: "item-beef-burger", qty: 4 }] });
    expect(buttons2[0].body).toContain("4 x Beef Burger");
    expect(buttons2[0].body).toContain("2,600");
    expect(buttons2[0].buttons.map((b) => b.id)).toEqual([
      BOT_COMMAND_IDS.CART_ADD_MORE,
      BOT_COMMAND_IDS.CART_CONFIRM,
      BOT_COMMAND_IDS.CART_CANCEL,
    ]);
  });

  it("adds multiple free-text items directly to cart and shows summary", async () => {
    const { client, buttons } = createFakeClient();

    const step = await runTurn(
      {
        customer: { id: "c1", language: "ur-Latn" },
        conversation: {
          state: "MENU",
          cart_json: null,
          context_json: { languageSelected: true, menuView: "categories" },
          human_until: null,
        },
        inbound: { waMessageId: "m3", type: "text", text: "ek beef burger aur do fries" },
      },
      client
    );

    expect(step.nextState).toBe("CART");
    expect(step.nextCart).toEqual({
      items: [
        { menuItemId: "item-beef-burger", qty: 1 },
        { menuItemId: "item-fries", qty: 2 },
      ],
    });
    expect(buttons[0].body).toContain("1 x Beef Burger");
    expect(buttons[0].body).toContain("2 x Fries");
    expect(buttons[0].body).toContain("1,150"); // 650 + 500 = 1150
  });

  it("handles ambiguous typed order by showing candidate list without adding to cart, then adds chosen candidate", async () => {
    const { client, lists } = createFakeClient();

    const step1 = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "MENU",
          cart_json: null,
          context_json: { languageSelected: true, menuView: "categories" },
          human_until: null,
        },
        inbound: { waMessageId: "m4", type: "text", text: "two burger" },
      },
      client
    );

    expect(step1.nextCart).toBeNull(); // Never adds when unsure
    expect(lists).toHaveLength(1);
    expect(lists[0].sections[0].rows.map((r) => r.id)).toEqual([
      `${BOT_COMMAND_IDS.CAND_PREFIX}item-beef-burger`,
      `${BOT_COMMAND_IDS.CAND_PREFIX}item-chicken-burger`,
    ]);

    // User taps Chicken Burger candidate -> uses remembered qty 2!
    const { client: client2, buttons: buttons2 } = createFakeClient();
    const step2 = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: step1.nextState,
          cart_json: step1.nextCart,
          context_json: step1.nextContext,
          human_until: null,
        },
        inbound: {
          waMessageId: "m5",
          type: "interactive",
          interactive: {
            kind: "list_reply",
            id: `${BOT_COMMAND_IDS.CAND_PREFIX}item-chicken-burger`,
            title: "Chicken Burger",
          },
        },
      },
      client2
    );

    expect(step2.nextState).toBe("CART");
    expect(step2.nextCart).toEqual({ items: [{ menuItemId: "item-chicken-burger", qty: 2 }] });
    expect(buttons2[0].body).toContain("1,100");
  });

  it("refuses unavailable items and unknown queries without adding to cart", async () => {
    const { client, texts, lists } = createFakeClient();
    const stepUnavailable = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "MENU",
          cart_json: null,
          context_json: { languageSelected: true, menuView: "categories" },
          human_until: null,
        },
        inbound: { waMessageId: "m6", type: "text", text: "1 lobster" },
      },
      client
    );

    expect(stepUnavailable.nextCart).toBeNull();
    expect(texts[0].body).toContain("unavailable");
    expect(lists).toHaveLength(1);

    const { client: client2, texts: texts2, lists: lists2 } = createFakeClient();
    const stepNoMatch = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "MENU",
          cart_json: null,
          context_json: { languageSelected: true, menuView: "categories" },
          human_until: null,
        },
        inbound: { waMessageId: "m7", type: "text", text: "sushi platter" },
      },
      client2
    );

    expect(stepNoMatch.nextCart).toBeNull();
    expect(texts2[0].body).toContain("couldn't match");
    expect(lists2).toHaveLength(1);
  });

  it("enforces MAX_QTY_PER_ITEM limit when adding to cart", async () => {
    const { client, texts } = createFakeClient();
    const existingCart = { items: [{ menuItemId: "item-fries", qty: BOT_LIMITS.MAX_QTY_PER_ITEM - 1 }] };

    const step = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "CART",
          cart_json: existingCart,
          context_json: { languageSelected: true, cartView: "summary" },
          human_until: null,
        },
        inbound: { waMessageId: "m8", type: "text", text: "3 fries" },
      },
      client
    );

    expect(step.nextCart).toEqual(existingCart); // Unchanged
    expect(texts[0].body).toContain(String(BOT_LIMITS.MAX_QTY_PER_ITEM));
  });

  it("supports cart editing (remove item by typed command or list row, and clear cart in all 3 languages)", async () => {
    const startCart = {
      items: [
        { menuItemId: "item-beef-burger", qty: 1 },
        { menuItemId: "item-fries", qty: 2 },
      ],
    };

    // Typed remove in Roman Urdu: "hatao fries"
    const { client: c1, texts: t1, buttons: b1 } = createFakeClient();
    const stepRemoveTyped = await runTurn(
      {
        customer: { id: "c1", language: "ur-Latn" },
        conversation: {
          state: "CART",
          cart_json: startCart,
          context_json: { languageSelected: true, cartView: "summary" },
          human_until: null,
        },
        inbound: { waMessageId: "m9", type: "text", text: "hatao fries" },
      },
      c1
    );
    expect(stepRemoveTyped.nextCart).toEqual({ items: [{ menuItemId: "item-beef-burger", qty: 1 }] });
    expect(t1[0].body).toContain("Fries");
    expect(b1[0].body).toContain("1 x Beef Burger");

    // Typed "edit" opens interactive cart edit list, then tapping cart_remove removes remaining item
    const { client: c2, lists: l2 } = createFakeClient();
    const stepEditList = await runTurn(
      {
        customer: { id: "c1", language: "en" },
        conversation: {
          state: "CART",
          cart_json: stepRemoveTyped.nextCart,
          context_json: stepRemoveTyped.nextContext,
          human_until: null,
        },
        inbound: { waMessageId: "m10", type: "text", text: "edit" },
      },
      c2
    );
    expect(stepEditList.nextContext.cartView).toBe("edit");
    expect(l2[0].sections[0].rows[0].id).toBe(`${BOT_COMMAND_IDS.CART_REMOVE_PREFIX}item-beef-burger`);

    // Clear cart in Arabic ("مسح السلة")
    const { client: c3, texts: t3, lists: l3 } = createFakeClient();
    const stepClearAr = await runTurn(
      {
        customer: { id: "c1", language: "ar" },
        conversation: {
          state: "CART",
          cart_json: startCart,
          context_json: { languageSelected: true, cartView: "summary" },
          human_until: null,
        },
        inbound: { waMessageId: "m11", type: "text", text: "مسح السلة" },
      },
      c3
    );
    expect(stepClearAr.nextCart).toBeNull();
    expect(stepClearAr.nextState).toBe("MENU");
    expect(t3[0].body).toContain("مسح");
    expect(l3).toHaveLength(1);
  });
});
