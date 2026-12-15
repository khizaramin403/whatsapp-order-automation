import crypto from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { OrderStatus, PaymentMethod, PaymentStatus } from "@prisma/client";
import { systemPrisma as prisma } from "../config/prisma";
import { LocalStorageProvider } from "../storage/localStorageProvider";
import type {
  DownloadMediaInput,
  IWhatsappClient,
  SendButtonsInput,
  SendListInput,
  SendTextInput,
} from "../whatsapp/client.interface";
import { encryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { createDirectClientDispatcher, handleInboundMessage } from "./botRunner";
import { BOT_LIMITS } from "./constants";
import { BOT_COMMAND_IDS } from "./menuBuilder";
import { processBotTurn } from "./stateMachine";
import type { BotHotelSettings, BotMenuData } from "./types";

interface FakeClientRecorder {
  texts: SendTextInput[];
  buttons: SendButtonsInput[];
  lists: SendListInput[];
  markedRead: string[];
  downloadMediaCalls: DownloadMediaInput[];
}

function createFakeClient(
  downloadHandler?: (input: DownloadMediaInput) => Promise<{
    buffer: Buffer;
    mimeType: string;
  }>
): { client: IWhatsappClient; calls: FakeClientRecorder } {
  const calls: FakeClientRecorder = {
    texts: [],
    buttons: [],
    lists: [],
    markedRead: [],
    downloadMediaCalls: [],
  };

  const client: IWhatsappClient = {
    sendText: vi.fn(async (input: SendTextInput) => {
      calls.texts.push(input);
      return { status: "sent" as const, waMessageId: `wamid.t.${calls.texts.length}` };
    }),
    sendButtons: vi.fn(async (input: SendButtonsInput) => {
      calls.buttons.push(input);
      return { status: "sent" as const, waMessageId: `wamid.b.${calls.buttons.length}` };
    }),
    sendList: vi.fn(async (input: SendListInput) => {
      calls.lists.push(input);
      return { status: "sent" as const, waMessageId: `wamid.l.${calls.lists.length}` };
    }),
    markAsRead: vi.fn(async (input) => {
      calls.markedRead.push(input.waMessageId);
      return { success: true };
    }),
    downloadMedia: vi.fn(async (input: DownloadMediaInput) => {
      calls.downloadMediaCalls.push(input);
      if (downloadHandler) {
        return downloadHandler(input);
      }
      return {
        buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
        mimeType: "image/png",
      };
    }),
  };

  return { client, calls };
}

describe("Checkout Flow (Cart -> Confirmed Order) - Step 4.5", () => {
  const CHECKOUT_HOTEL_ID = "cccccccc-cccc-4000-8000-000000000001";
  const CHECKOUT_CAT_ID = "cccccccc-cccc-4000-8000-000000000010";
  const CHECKOUT_ITEM_BIRYANI_ID = "cccccccc-cccc-4000-8000-000000000020";
  const CHECKOUT_ITEM_NAAN_ID = "cccccccc-cccc-4000-8000-000000000021";
  const CHECKOUT_PHONE_ID = `checkout_wa_${Date.now()}`;
  const FAKE_TOKEN = "fake_checkout_access_token_xyz";

  let tempStorageDir: string;
  let testStorage: LocalStorageProvider;
  const createdCustomerIds: string[] = [];

  beforeAll(async () => {
    tempStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), "wa-proofs-test-"));
    testStorage = new LocalStorageProvider(tempStorageDir);

    await prisma.restaurant.upsert({
      where: { id: CHECKOUT_HOTEL_ID },
      create: {
        id: CHECKOUT_HOTEL_ID,
        name: "Checkout Test Hotel",
        slug: "checkout-test-hotel",
        currency: "PKR",
        timezone: "Asia/Karachi",
        default_language: "en",
        delivery_fee: 15000, // Rs 150
        minimum_order: 50000, // Rs 500
        delivery_area: "Gulberg & DHA Lahore",
        payment_account: "Meezan Bank PK36MEZN000123456",
        payment_instructions: "Transfer and share screenshot",
        is_active: true,
      },
      update: {
        delivery_fee: 15000,
        minimum_order: 50000,
        delivery_area: "Gulberg & DHA Lahore",
        payment_account: "Meezan Bank PK36MEZN000123456",
        payment_instructions: "Transfer and share screenshot",
        is_active: true,
      },
    });

    await prisma.restaurantWhatsapp.upsert({
      where: { restaurant_id: CHECKOUT_HOTEL_ID },
      create: {
        restaurant_id: CHECKOUT_HOTEL_ID,
        phone_number_id: CHECKOUT_PHONE_ID,
        waba_id: "waba_checkout_test",
        access_token_enc: encryptWhatsappToken(FAKE_TOKEN),
      },
      update: {
        phone_number_id: CHECKOUT_PHONE_ID,
        access_token_enc: encryptWhatsappToken(FAKE_TOKEN),
      },
    });

    await prisma.menuCategory.upsert({
      where: { id: CHECKOUT_CAT_ID },
      create: { id: CHECKOUT_CAT_ID, restaurant_id: CHECKOUT_HOTEL_ID, sort_order: 1 },
      update: {},
    });

    for (const tr of [
      { lang: "en", name: "Mains" },
      { lang: "ar", name: "الرئيسية" },
      { lang: "ur-Latn", name: "Khaas Khanay" },
    ]) {
      await prisma.menuTranslation.upsert({
        where: {
          restaurant_id_entity_type_entity_id_language: {
            restaurant_id: CHECKOUT_HOTEL_ID,
            entity_type: "category",
            entity_id: CHECKOUT_CAT_ID,
            language: tr.lang,
          },
        },
        create: {
          restaurant_id: CHECKOUT_HOTEL_ID,
          entity_type: "category",
          entity_id: CHECKOUT_CAT_ID,
          language: tr.lang,
          name: tr.name,
        },
        update: { name: tr.name },
      });
    }

    await prisma.menuItem.upsert({
      where: { id: CHECKOUT_ITEM_BIRYANI_ID },
      create: {
        id: CHECKOUT_ITEM_BIRYANI_ID,
        restaurant_id: CHECKOUT_HOTEL_ID,
        category_id: CHECKOUT_CAT_ID,
        price: 58000, // Rs 580
        is_available: true,
        sort_order: 1,
      },
      update: { price: 58000, is_available: true },
    });

    for (const tr of [
      { lang: "en", name: "Chicken Biryani", aliases: ["biryani"] },
      { lang: "ar", name: "برياني دجاج", aliases: ["برياني"] },
      { lang: "ur-Latn", name: "Chicken Biryani", aliases: ["biryani"] },
    ]) {
      await prisma.menuTranslation.upsert({
        where: {
          restaurant_id_entity_type_entity_id_language: {
            restaurant_id: CHECKOUT_HOTEL_ID,
            entity_type: "item",
            entity_id: CHECKOUT_ITEM_BIRYANI_ID,
            language: tr.lang,
          },
        },
        create: {
          restaurant_id: CHECKOUT_HOTEL_ID,
          entity_type: "item",
          entity_id: CHECKOUT_ITEM_BIRYANI_ID,
          language: tr.lang,
          name: tr.name,
          aliases: tr.aliases,
        },
        update: { name: tr.name, aliases: tr.aliases },
      });
    }

    await prisma.menuItem.upsert({
      where: { id: CHECKOUT_ITEM_NAAN_ID },
      create: {
        id: CHECKOUT_ITEM_NAAN_ID,
        restaurant_id: CHECKOUT_HOTEL_ID,
        category_id: CHECKOUT_CAT_ID,
        price: 10000, // Rs 100 (below Rs 500 minimum_order)
        is_available: true,
        sort_order: 2,
      },
      update: { price: 10000, is_available: true },
    });

    for (const tr of [
      { lang: "en", name: "Garlic Naan", aliases: ["naan"] },
      { lang: "ar", name: "خبز نان", aliases: ["نان"] },
      { lang: "ur-Latn", name: "Garlic Naan", aliases: ["naan"] },
    ]) {
      await prisma.menuTranslation.upsert({
        where: {
          restaurant_id_entity_type_entity_id_language: {
            restaurant_id: CHECKOUT_HOTEL_ID,
            entity_type: "item",
            entity_id: CHECKOUT_ITEM_NAAN_ID,
            language: tr.lang,
          },
        },
        create: {
          restaurant_id: CHECKOUT_HOTEL_ID,
          entity_type: "item",
          entity_id: CHECKOUT_ITEM_NAAN_ID,
          language: tr.lang,
          name: tr.name,
          aliases: tr.aliases,
        },
        update: { name: tr.name, aliases: tr.aliases },
      });
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.paymentProof.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.orderEvent.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.orderItem.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.order.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.conversation.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
    }
    await prisma.menuTranslation.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.menuItem.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.menuCategory.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.restaurantWhatsapp.deleteMany({ where: { restaurant_id: CHECKOUT_HOTEL_ID } });
    await prisma.restaurant.deleteMany({ where: { id: CHECKOUT_HOTEL_ID } });
    await fs.rm(tempStorageDir, { recursive: true, force: true });
  });

  async function createCustomerWithCart(
    language: "en" | "ar" | "ur-Latn",
    items: Array<{ menuItemId: string; qty: number }>,
    lastAddress: string | null = null
  ) {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await prisma.customer.create({
      data: {
        restaurant_id: CHECKOUT_HOTEL_ID,
        phone,
        name: `Checkout Customer ${language}`,
        language,
        last_address: lastAddress,
        last_inbound_at: new Date(),
      },
    });
    createdCustomerIds.push(customer.id);

    await prisma.conversation.create({
      data: {
        restaurant_id: CHECKOUT_HOTEL_ID,
        customer_id: customer.id,
        state: "CART",
        cart_json: { items },
        context_json: { languageSelected: true, cartView: "summary" },
      },
    });

    return customer;
  }

  async function sendTurn(
    customerId: string,
    msg: {
      type: string;
      body: string | null;
    },
    client: IWhatsappClient
  ) {
    return handleInboundMessage(
      {
        restaurantId: CHECKOUT_HOTEL_ID,
        customerId,
        messageId: crypto.randomUUID(),
        waMessageId: `wamid.chk.${crypto.randomUUID()}`,
        phoneNumberId: CHECKOUT_PHONE_ID,
        messageType: msg.type,
        body: msg.body,
        receivedAt: new Date().toISOString(),
      },
      {
        whatsappClient: client,
        storage: testStorage,
        dispatchAction: createDirectClientDispatcher(client, {
          phoneNumberId: CHECKOUT_PHONE_ID,
          accessToken: FAKE_TOKEN,
        }),
      }
    );
  }

  it.each(["en", "ar", "ur-Latn"] as const)(
    "completes full COD delivery flow in %s with location pin, order creation, and last_address persistence",
    async (lang) => {
      const customer = await createCustomerWithCart(lang, [
        { menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 2 }, // 1160 + 150 delivery = Rs 1,310
      ]);
      const { client, calls } = createFakeClient();

      // 1. Confirm cart -> ORDER_TYPE (Delivery / Dine-in only, NO Pickup)
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.CART_CONFIRM, title: "Confirm" }),
        },
        client
      );
      expect(calls.buttons[0].buttons.map((b) => b.id)).toEqual([
        BOT_COMMAND_IDS.ORDER_TYPE_DELIVERY,
        BOT_COMMAND_IDS.ORDER_TYPE_DINE_IN,
        BOT_COMMAND_IDS.CMD_CANCEL,
      ]);

      // 2. Choose Delivery -> ADDRESS (shows delivery area note, fee, total)
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({
            kind: "button_reply",
            id: BOT_COMMAND_IDS.ORDER_TYPE_DELIVERY,
            title: "Delivery",
          }),
        },
        client
      );
      expect(calls.texts[0].body).toContain("Gulberg & DHA Lahore");
      expect(calls.texts[0].body).toContain("150");
      expect(calls.texts[0].body).toContain("1,310");

      // 3. Send WhatsApp location pin -> saves address & asks PAYMENT_METHOD
      await sendTurn(
        customer.id,
        {
          type: "location",
          body: JSON.stringify({
            latitude: 31.5204,
            longitude: 74.3587,
            name: "Liberty Market",
            address: "Gulberg III",
          }),
        },
        client
      );
      expect(calls.buttons[1].buttons.map((b) => b.id)).toEqual([
        BOT_COMMAND_IDS.PAY_COD,
        BOT_COMMAND_IDS.PAY_ONLINE,
        BOT_COMMAND_IDS.CMD_CANCEL,
      ]);

      // 4. Choose COD -> shows final order summary & asks final confirmation
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.PAY_COD, title: "COD" }),
        },
        client
      );
      expect(calls.buttons[2].buttons.map((b) => b.id)).toEqual([
        BOT_COMMAND_IDS.COD_CONFIRM,
        BOT_COMMAND_IDS.CMD_CANCEL,
      ]);

      // 5. Final confirm -> creates Order, OrderItem, OrderEvent, sets CONFIRMED
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({
            kind: "button_reply",
            id: BOT_COMMAND_IDS.COD_CONFIRM,
            title: "Place order",
          }),
        },
        client
      );

      const order = await prisma.order.findFirst({
        where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
        include: { items: true, events: true },
      });
      expect(order).not.toBeNull();
      expect(order?.status).toBe(OrderStatus.PENDING);
      expect(order?.payment_method).toBe(PaymentMethod.cod);
      expect(order?.payment_status).toBe(PaymentStatus.pending);
      expect(order?.subtotal).toBe(116000);
      expect(order?.delivery_fee).toBe(15000);
      expect(order?.total).toBe(131000);
      expect(order?.address).toContain("31.520400, 74.358700");
      expect(order?.items).toHaveLength(1);
      expect(order?.items[0].name_snapshot).toBe("Chicken Biryani");
      expect(order?.events).toHaveLength(1);
      expect(order?.events[0].status).toBe(OrderStatus.PENDING);

      const updatedCustomer = await prisma.customer.findUnique({ where: { id: customer.id } });
      expect(updatedCustomer?.last_address).toContain("Liberty Market");

      const confirmText = calls.texts[calls.texts.length - 1].body;
      expect(confirmText).toContain(order!.number);
      expect(confirmText).toContain("1,310");
    }
  );

  it.each(["en", "ar", "ur-Latn"] as const)(
    "completes full Online Payment flow in %s with media download, local storage, and pending_check",
    async (lang) => {
      const customer = await createCustomerWithCart(lang, [
        { menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 }, // Rs 580 (dine-in = 580)
      ]);
      const fakePngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 99, 88, 77]);
      const { client, calls } = createFakeClient(async () => ({
        buffer: fakePngBytes,
        mimeType: "image/png",
      }));

      // Confirm cart -> Dine-in -> Skip table -> Online Payment -> Send Image
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.CART_CONFIRM, title: "Confirm" }),
        },
        client
      );
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({
            kind: "button_reply",
            id: BOT_COMMAND_IDS.ORDER_TYPE_DINE_IN,
            title: "Dine-in",
          }),
        },
        client
      );
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.ADDR_SKIP, title: "Skip" }),
        },
        client
      );
      await sendTurn(
        customer.id,
        {
          type: "interactive",
          body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.PAY_ONLINE, title: "Online" }),
        },
        client
      );

      // Should include hotel payment account & instructions
      const instrBody = calls.texts[calls.texts.length - 1].body;
      expect(instrBody).toContain("Meezan Bank PK36MEZN000123456");
      expect(instrBody).toContain("580");

      // Sending text in AWAITING_SCREENSHOT reminds customer
      await sendTurn(customer.id, { type: "text", body: "I sent the money" }, client);
      expect(calls.downloadMediaCalls).toHaveLength(0);

      // Send image proof -> downloads media, stores file, creates order & payment_proof
      await sendTurn(
        customer.id,
        {
          type: "image",
          body: JSON.stringify({ id: "wa_media_proof_123", mimeType: "image/png" }),
        },
        client
      );

      expect(calls.downloadMediaCalls).toHaveLength(1);
      expect(calls.downloadMediaCalls[0].mediaId).toBe("wa_media_proof_123");

      const order = await prisma.order.findFirst({
        where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
        include: { payment_proofs: true },
      });
      expect(order).not.toBeNull();
      expect(order?.payment_method).toBe(PaymentMethod.online);
      expect(order?.payment_status).toBe(PaymentStatus.pending_check);
      expect(order?.delivery_fee).toBe(0);
      expect(order?.total).toBe(58000);
      expect(order?.payment_proofs).toHaveLength(1);

      const storedFile = await testStorage.getPaymentProof({
        restaurantId: CHECKOUT_HOTEL_ID,
        storageKey: order!.payment_proofs[0].storage_key,
      });
      expect(storedFile).not.toBeNull();
      expect(storedFile?.contentType).toBe("image/png");
      expect(storedFile?.sizeBytes).toBe(fakePngBytes.byteLength);
      storedFile?.stream.destroy();
    }
  );

  it("enforces minimum_order and returns to cart when subtotal is too low", async () => {
    const customer = await createCustomerWithCart("en", [
      { menuItemId: CHECKOUT_ITEM_NAAN_ID, qty: 1 }, // Rs 100 < Rs 500 minimum
    ]);
    const { client, calls } = createFakeClient();

    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.CART_CONFIRM, title: "Confirm" }),
      },
      client
    );

    const conv = await prisma.conversation.findFirst({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
    });
    expect(conv?.state).toBe("CART");
    expect(calls.texts[0].body).toContain("500");
    expect(calls.buttons[0].buttons.map((b) => b.id)).toContain(BOT_COMMAND_IDS.CART_ADD_MORE);
  });

  it("offers returning customer saved address with buttons and reuses it on tap", async () => {
    const customer = await createCustomerWithCart(
      "en",
      [{ menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 }],
      "House 99, DHA Phase 5"
    );
    const { client, calls } = createFakeClient();

    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.CART_CONFIRM, title: "Confirm" }),
      },
      client
    );
    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({
          kind: "button_reply",
          id: BOT_COMMAND_IDS.ORDER_TYPE_DELIVERY,
          title: "Delivery",
        }),
      },
      client
    );

    const reuseBtnCall = calls.buttons[calls.buttons.length - 1];
    expect(reuseBtnCall.body).toContain("House 99, DHA Phase 5");
    expect(reuseBtnCall.buttons.map((b) => b.id)).toEqual([
      BOT_COMMAND_IDS.ADDR_REUSE,
      BOT_COMMAND_IDS.ADDR_NEW,
      BOT_COMMAND_IDS.CMD_CANCEL,
    ]);

    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.ADDR_REUSE, title: "Reuse" }),
      },
      client
    );

    const conv = await prisma.conversation.findFirst({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
    });
    expect(conv?.state).toBe("PAYMENT_METHOD");
    expect((conv?.context_json as { address?: string }).address).toBe("House 99, DHA Phase 5");
  });

  it("rejects oversized or invalid-MIME payment proofs without creating an order", async () => {
    const customer = await createCustomerWithCart("en", [
      { menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 },
    ]);
    await prisma.conversation.updateMany({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
      data: {
        state: "AWAITING_SCREENSHOT",
        context_json: { languageSelected: true, orderType: "dine_in", paymentMethod: "online" },
      },
    });

    const { client: bigClient, calls: bigCalls } = createFakeClient(async () => ({
      buffer: Buffer.alloc(BOT_LIMITS.MAX_PROOF_FILE_BYTES + 10),
      mimeType: "image/jpeg",
    }));

    await sendTurn(
      customer.id,
      {
        type: "image",
        body: JSON.stringify({ id: "too_big_media", mimeType: "image/jpeg" }),
      },
      bigClient
    );

    expect(bigCalls.texts[0].body).toContain("5 MB");
    const ordersAfterBig = await prisma.order.findMany({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
    });
    expect(ordersAfterBig).toHaveLength(0);

    // Unsupported MIME type rejected
    const { client: badMimeClient, calls: badMimeCalls } = createFakeClient();
    await sendTurn(
      customer.id,
      {
        type: "document",
        body: JSON.stringify({ id: "zip_media", mime_type: "application/zip" }),
      },
      badMimeClient
    );
    expect(badMimeCalls.downloadMediaCalls).toHaveLength(0);
    expect(badMimeCalls.texts[0].body).toContain("JPEG, PNG, WebP");
  });

  it("handles post-CONFIRMED 'menu' (new order) and 'cancel' while PENDING vs ACCEPTED", async () => {
    const customer = await createCustomerWithCart("en", [
      { menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 },
    ]);
    const { client, calls } = createFakeClient();

    // Place a COD order
    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.CART_CONFIRM, title: "Confirm" }),
      },
      client
    );
    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({
          kind: "button_reply",
          id: BOT_COMMAND_IDS.ORDER_TYPE_DINE_IN,
          title: "Dine-in",
        }),
      },
      client
    );
    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.ADDR_SKIP, title: "Skip" }),
      },
      client
    );
    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({ kind: "button_reply", id: BOT_COMMAND_IDS.PAY_COD, title: "COD" }),
      },
      client
    );
    await sendTurn(
      customer.id,
      {
        type: "interactive",
        body: JSON.stringify({
          kind: "button_reply",
          id: BOT_COMMAND_IDS.COD_CONFIRM,
          title: "Place order",
        }),
      },
      client
    );

    const createdOrder = await prisma.order.findFirstOrThrow({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
    });

    // Cancel while PENDING -> cancels order and adds CANCELLED event
    await sendTurn(customer.id, { type: "text", body: "cancel" }, client);
    const cancelledOrder = await prisma.order.findUniqueOrThrow({
      where: { id: createdOrder.id },
      include: { events: true },
    });
    expect(cancelledOrder.status).toBe(OrderStatus.CANCELLED);
    expect(cancelledOrder.events.some((e) => e.status === OrderStatus.CANCELLED)).toBe(true);
    expect(calls.texts[calls.texts.length - 1].body).toContain("cancelled");

    // Create another order that is already ACCEPTED -> "cancel" must NOT cancel it
    const acceptedOrder = await prisma.order.create({
      data: {
        restaurant_id: CHECKOUT_HOTEL_ID,
        customer_id: customer.id,
        number: "9099",
        type: "dine_in",
        status: OrderStatus.ACCEPTED,
        payment_method: PaymentMethod.cod,
        payment_status: PaymentStatus.pending,
        subtotal: 58000,
        delivery_fee: 0,
        total: 58000,
      },
    });

    await prisma.conversation.updateMany({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
      data: {
        state: "CONFIRMED",
        cart_json: undefined,
        context_json: {
          languageSelected: true,
          lastOrderId: acceptedOrder.id,
          lastOrderNumber: acceptedOrder.number,
        },
      },
    });

    await sendTurn(customer.id, { type: "text", body: "cancel" }, client);
    const stillAccepted = await prisma.order.findUniqueOrThrow({
      where: { id: acceptedOrder.id },
    });
    expect(stillAccepted.status).toBe(OrderStatus.ACCEPTED);
    expect(calls.texts[calls.texts.length - 1].body).toContain("contact the hotel");

    // Sending "menu" from CONFIRMED starts a new order in MENU
    await sendTurn(customer.id, { type: "text", body: "menu" }, client);
    const convAfterMenu = await prisma.conversation.findFirst({
      where: { restaurant_id: CHECKOUT_HOTEL_ID, customer_id: customer.id },
    });
    expect(convAfterMenu?.state).toBe("MENU");
    expect(calls.lists.length).toBeGreaterThan(0);
  });

  it("handles wrong inputs cleanly at ORDER_TYPE, ADDRESS, and PAYMENT_METHOD without crashing", () => {
    const hotel: BotHotelSettings = {
      id: CHECKOUT_HOTEL_ID,
      name: "Test Hotel",
      currency: "PKR",
      default_language: "en",
      delivery_fee: 15000,
      minimum_order: 50000,
      delivery_area: "Gulberg",
    };
    const menu: BotMenuData = {
      categories: [],
      items: [
        {
          id: CHECKOUT_ITEM_BIRYANI_ID,
          category_id: CHECKOUT_CAT_ID,
          price: 58000,
          is_available: true,
          sort_order: 1,
          translations: [{ language: "en", name: "Biryani", description: null, aliases: [] }],
        },
      ],
    };

    const badOrderType = processBotTurn({
      customer: { id: "c1", language: "en" },
      conversation: {
        state: "ORDER_TYPE",
        cart_json: { items: [{ menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 }] },
        context_json: { languageSelected: true },
        human_until: null,
      },
      hotel,
      menu,
      inbound: { waMessageId: "w1", type: "text", text: "pickup" },
    });
    expect(badOrderType.nextState).toBe("ORDER_TYPE");
    expect(badOrderType.outboundActions).toHaveLength(2);

    const shortAddress = processBotTurn({
      customer: { id: "c1", language: "en" },
      conversation: {
        state: "ADDRESS",
        cart_json: { items: [{ menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 }] },
        context_json: { languageSelected: true, orderType: "delivery", addressView: "awaiting_input" },
        human_until: null,
      },
      hotel,
      menu,
      inbound: { waMessageId: "w2", type: "text", text: "ab" },
    });
    expect(shortAddress.nextState).toBe("ADDRESS");
    expect(shortAddress.outboundActions[0]).toMatchObject({ type: "send_text" });

    const badPayment = processBotTurn({
      customer: { id: "c1", language: "en" },
      conversation: {
        state: "PAYMENT_METHOD",
        cart_json: { items: [{ menuItemId: CHECKOUT_ITEM_BIRYANI_ID, qty: 1 }] },
        context_json: { languageSelected: true, orderType: "delivery", address: "House 12, Gulberg", paymentView: "choose" },
        human_until: null,
      },
      hotel,
      menu,
      inbound: { waMessageId: "w3", type: "text", text: "crypto" },
    });
    expect(badPayment.nextState).toBe("PAYMENT_METHOD");
    expect(badPayment.outboundActions).toHaveLength(2);
  });
});
