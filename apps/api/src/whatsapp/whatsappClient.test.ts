import crypto from "crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { logger } from "../utils/logger";
import { WHATSAPP_LIMITS } from "./constants";
import {
  WhatsappPermanentError,
  WhatsappTokenError,
  WhatsappTransientError,
  WhatsappValidationError,
} from "./errors";
import {
  MetaWhatsappClient,
  isCustomerWindowOpen,
  truncateWhatsappText,
} from "./metaClient";
import { decryptWhatsappToken, encryptWhatsappToken } from "./tokenCrypto";

describe("Token Encryption (AES-256-GCM)", () => {
  it("encrypts and decrypts a token round-trip with a 64-char hex key", () => {
    const keyHex = crypto.randomBytes(32).toString("hex");
    const secretToken = "EAABsbCS1iHgBA_super_secret_token_value_12345";

    const encrypted1 = encryptWhatsappToken(secretToken, keyHex);
    const encrypted2 = encryptWhatsappToken(secretToken, keyHex);

    expect(encrypted1).toMatch(/^enc:v1:/);
    expect(encrypted1).not.toContain(secretToken);
    expect(encrypted1).not.toBe(encrypted2); // Random IV per encryption
    expect(decryptWhatsappToken(encrypted1, keyHex)).toBe(secretToken);
    expect(decryptWhatsappToken(encrypted2, keyHex)).toBe(secretToken);
  });

  it("encrypts and decrypts a token round-trip with a 32-byte base64 key", () => {
    const keyB64 = crypto.randomBytes(32).toString("base64");
    const secretToken = "EAAG_base64_key_token_98765";

    const encrypted = encryptWhatsappToken(secretToken, keyB64);
    expect(decryptWhatsappToken(encrypted, keyB64)).toBe(secretToken);
  });

  it("fails loudly on wrong key or tampered ciphertext", () => {
    const key1 = crypto.randomBytes(32).toString("hex");
    const key2 = crypto.randomBytes(32).toString("hex");
    const encrypted = encryptWhatsappToken("secret_token", key1);

    expect(() => decryptWhatsappToken(encrypted, key2)).toThrow();

    const parts = encrypted.split(":");
    parts[4] = "tamperedCiphertext";
    expect(() => decryptWhatsappToken(parts.join(":"), key1)).toThrow();
    expect(() => decryptWhatsappToken("not_encrypted", key1)).toThrow();
  });
});

describe("MetaWhatsappClient", () => {
  const TEST_TOKEN = "EAAB_SECRET_TOKEN_NEVER_LOG_ME_999";
  const TEST_PHONE_ID = "109876543210987";
  const OPEN_WINDOW_DATE = new Date(Date.now() - 60 * 60 * 1000); // 1 hour ago

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("Payload shapes & Meta Graph API endpoints", () => {
    it("sends text message with exact Meta Cloud API payload shape", async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.out.text.1" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      const client = new MetaWhatsappClient({
        graphBaseUrl: "https://graph.facebook.com",
        apiVersion: "v27.0",
        fetchFn: fetchMock,
      });

      const result = await client.sendText({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        to: "+923001234567",
        lastInboundAt: OPEN_WINDOW_DATE,
        body: "Your order #1001 is confirmed!",
      });

      expect(result).toEqual({ status: "sent", waMessageId: "wamid.out.text.1" });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://graph.facebook.com/v27.0/${TEST_PHONE_ID}/messages`);
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TEST_TOKEN}`);
      expect(JSON.parse(init?.body as string)).toEqual({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "923001234567",
        type: "text",
        text: {
          preview_url: false,
          body: "Your order #1001 is confirmed!",
        },
      });
    });

    it("sends interactive reply buttons with exact Meta payload shape and safe truncation", async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: "wamid.out.btn.1" }] }), { status: 200 })
      );

      const client = new MetaWhatsappClient({
        graphBaseUrl: "https://graph.facebook.com",
        apiVersion: "v27.0",
        fetchFn: fetchMock,
      });

      const result = await client.sendButtons({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        to: "+923001234567",
        lastInboundAt: OPEN_WINDOW_DATE,
        headerText: "A".repeat(80),
        body: "Please select your preferred language:",
        footerText: "F".repeat(75),
        buttons: [
          { id: "lang_en", title: "English Language Option Exceeding Limit" },
          { id: "lang_ur", title: "Roman Urdu" },
          { id: "lang_ar", title: "Arabic" },
        ],
      });

      expect(result).toEqual({ status: "sent", waMessageId: "wamid.out.btn.1" });

      const [, init] = fetchMock.mock.calls[0];
      const sentPayload = JSON.parse(init?.body as string);
      expect(sentPayload).toEqual({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "923001234567",
        type: "interactive",
        interactive: {
          type: "button",
          header: {
            type: "text",
            text: truncateWhatsappText("A".repeat(80), WHATSAPP_LIMITS.INTERACTIVE_HEADER_TEXT_MAX_CHARS),
          },
          body: {
            text: "Please select your preferred language:",
          },
          footer: {
            text: truncateWhatsappText("F".repeat(75), WHATSAPP_LIMITS.INTERACTIVE_FOOTER_TEXT_MAX_CHARS),
          },
          action: {
            buttons: [
              {
                type: "reply",
                reply: {
                  id: "lang_en",
                  title: truncateWhatsappText(
                    "English Language Option Exceeding Limit",
                    WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS
                  ),
                },
              },
              { type: "reply", reply: { id: "lang_ur", title: "Roman Urdu" } },
              { type: "reply", reply: { id: "lang_ar", title: "Arabic" } },
            ],
          },
        },
      });
      expect(sentPayload.interactive.action.buttons[0].reply.title.length).toBe(
        WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS
      );
      expect(sentPayload.interactive.header.text.length).toBe(
        WHATSAPP_LIMITS.INTERACTIVE_HEADER_TEXT_MAX_CHARS
      );
      expect(sentPayload.interactive.footer.text.length).toBe(
        WHATSAPP_LIMITS.INTERACTIVE_FOOTER_TEXT_MAX_CHARS
      );
    });

    it("sends interactive list with exact Meta payload shape and safe truncation", async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: "wamid.out.list.1" }] }), { status: 200 })
      );

      const client = new MetaWhatsappClient({
        graphBaseUrl: "https://graph.facebook.com",
        apiVersion: "v27.0",
        fetchFn: fetchMock,
      });

      const result = await client.sendList({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        to: "+923001234567",
        lastInboundAt: OPEN_WINDOW_DATE,
        body: "Choose an item from our menu:",
        buttonText: "Open Full Menu List Button",
        sections: [
          {
            title: "Main Course & Biryani Specials",
            rows: [
              {
                id: "item_biryani",
                title: "Special Chicken Dum Biryani Deluxe",
                description: "D".repeat(90),
              },
            ],
          },
        ],
      });

      expect(result).toEqual({ status: "sent", waMessageId: "wamid.out.list.1" });

      const [, init] = fetchMock.mock.calls[0];
      const sentPayload = JSON.parse(init?.body as string);
      expect(sentPayload.type).toBe("interactive");
      expect(sentPayload.interactive.type).toBe("list");
      expect(sentPayload.interactive.action.button.length).toBe(
        WHATSAPP_LIMITS.LIST_BUTTON_TEXT_MAX_CHARS
      );
      expect(sentPayload.interactive.action.sections[0].title.length).toBe(
        WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
      );
      expect(sentPayload.interactive.action.sections[0].rows[0].title.length).toBe(
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      );
      expect(sentPayload.interactive.action.sections[0].rows[0].description.length).toBe(
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      );
    });

    it("marks inbound messages as read and downloads media in two steps", async () => {
      const mediaBytes = Uint8Array.from([137, 80, 78, 71, 1, 2, 3]);
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123",
              mime_type: "image/jpeg",
              sha256: "abc123",
              file_size: 7,
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(mediaBytes, {
            status: 200,
            headers: { "Content-Type": "image/jpeg" },
          })
        );

      const client = new MetaWhatsappClient({
        graphBaseUrl: "https://graph.facebook.com",
        apiVersion: "v27.0",
        fetchFn: fetchMock,
      });

      const readRes = await client.markAsRead({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        waMessageId: "wamid.in.1",
      });
      expect(readRes).toEqual({ success: true });
      expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
        messaging_product: "whatsapp",
        status: "read",
        message_id: "wamid.in.1",
      });

      const downloaded = await client.downloadMedia({
        accessToken: TEST_TOKEN,
        mediaId: "media_id_555",
      });
      expect(fetchMock.mock.calls[1][0]).toBe("https://graph.facebook.com/v27.0/media_id_555");
      expect(fetchMock.mock.calls[2][0]).toBe(
        "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123"
      );
      expect((fetchMock.mock.calls[2][1]?.headers as Record<string, string>).Authorization).toBe(
        `Bearer ${TEST_TOKEN}`
      );
      expect(downloaded.mimeType).toBe("image/jpeg");
      expect(downloaded.buffer.equals(Buffer.from(mediaBytes))).toBe(true);
    });
  });

  describe("Limits validation (fails loudly when message cannot fit)", () => {
    it("throws WhatsappValidationError when limits are exceeded", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      const client = new MetaWhatsappClient({ fetchFn: fetchMock });

      // Text body > 4096
      await expect(
        client.sendText({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "x".repeat(WHATSAPP_LIMITS.TEXT_BODY_MAX_CHARS + 1),
        })
      ).rejects.toThrow(WhatsappValidationError);

      // Interactive body > 1024
      await expect(
        client.sendButtons({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "x".repeat(WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS + 1),
          buttons: [{ id: "b1", title: "Yes" }],
        })
      ).rejects.toThrow(WhatsappValidationError);

      // More than 3 reply buttons
      await expect(
        client.sendButtons({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Pick one:",
          buttons: [
            { id: "1", title: "One" },
            { id: "2", title: "Two" },
            { id: "3", title: "Three" },
            { id: "4", title: "Four" },
          ],
        })
      ).rejects.toThrow(WhatsappValidationError);

      // More than 10 total list rows
      await expect(
        client.sendList({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Menu:",
          buttonText: "Menu",
          sections: [
            {
              title: "Items",
              rows: Array.from({ length: 11 }, (_, idx) => ({
                id: `r_${idx}`,
                title: `Item ${idx}`,
              })),
            },
          ],
        })
      ).rejects.toThrow(WhatsappValidationError);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("24-hour customer service window", () => {
    it("correctly evaluates window open/closed boundary", () => {
      const now = new Date("2026-12-11T12:00:00.000Z");
      expect(isCustomerWindowOpen(null, now)).toBe(false);
      expect(isCustomerWindowOpen(new Date("2026-12-10T11:59:59.000Z"), now)).toBe(false);
      expect(isCustomerWindowOpen(new Date("2026-12-10T12:00:00.000Z"), now)).toBe(false);
      expect(isCustomerWindowOpen(new Date("2026-12-10T12:00:01.000Z"), now)).toBe(true);
    });

    it("refuses free-form messages with 'window_closed' and logs without calling Meta", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => logger);
      const client = new MetaWhatsappClient({ fetchFn: fetchMock });

      const closedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);

      const res1 = await client.sendText({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        to: "+923001234567",
        lastInboundAt: closedAt,
        restaurantId: "rest-1",
        customerId: "cust-1",
        body: "Hello after 25 hours",
      });

      const res2 = await client.sendButtons({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        to: "+923001234567",
        lastInboundAt: null,
        restaurantId: "rest-1",
        customerId: "cust-1",
        body: "Pick",
        buttons: [{ id: "a", title: "A" }],
      });

      const res3 = await client.sendList({
        phoneNumberId: TEST_PHONE_ID,
        accessToken: TEST_TOKEN,
        to: "+923001234567",
        lastInboundAt: closedAt,
        restaurantId: "rest-1",
        customerId: "cust-1",
        body: "Menu",
        buttonText: "Open",
        sections: [{ title: "Food", rows: [{ id: "1", title: "Biryani" }] }],
      });

      expect(res1).toEqual({ status: "window_closed" });
      expect(res2).toEqual({ status: "window_closed" });
      expect(res3).toEqual({ status: "window_closed" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(3);

      for (const call of warnSpy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain(TEST_TOKEN);
        expect(JSON.stringify(call)).not.toContain("923001234567");
      }
    });
  });

  describe("Meta API error classification & secret safety", () => {
    it("throws WhatsappTransientError on 5xx, 429, and network errors", async () => {
      const fetch500 = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ error: { message: "Server error" } }), { status: 500 }));
      const client500 = new MetaWhatsappClient({ fetchFn: fetch500 });
      await expect(
        client500.sendText({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Hi",
        })
      ).rejects.toThrow(WhatsappTransientError);

      const fetch429 = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: { code: 130429, message: "Rate limit hit" } }), {
            status: 429,
          })
        );
      const client429 = new MetaWhatsappClient({ fetchFn: fetch429 });
      await expect(
        client429.sendText({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Hi",
        })
      ).rejects.toThrow(WhatsappTransientError);

      const fetchNet = vi.fn<typeof fetch>().mockRejectedValue(new Error("ECONNRESET"));
      const clientNet = new MetaWhatsappClient({ fetchFn: fetchNet });
      await expect(
        clientNet.sendText({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Hi",
        })
      ).rejects.toThrow(WhatsappTransientError);
    });

    it("throws WhatsappTokenError on 401 / code 190 and WhatsappPermanentError on 131026", async () => {
      const fetch401 = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              message: "Session has expired",
              type: "OAuthException",
              code: 190,
            },
          }),
          { status: 401 }
        )
      );
      const client401 = new MetaWhatsappClient({ fetchFn: fetch401 });
      await expect(
        client401.sendText({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Hi",
        })
      ).rejects.toThrow(WhatsappTokenError);

      const fetchInvalidRecipient = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              message: "Message undeliverable",
              code: 131026,
            },
          }),
          { status: 400 }
        )
      );
      const clientBadRecip = new MetaWhatsappClient({ fetchFn: fetchInvalidRecipient });
      await expect(
        clientBadRecip.sendText({
          phoneNumberId: TEST_PHONE_ID,
          accessToken: TEST_TOKEN,
          to: "+923001234567",
          lastInboundAt: OPEN_WINDOW_DATE,
          body: "Hi",
        })
      ).rejects.toThrow(WhatsappPermanentError);
    });
  });
});
