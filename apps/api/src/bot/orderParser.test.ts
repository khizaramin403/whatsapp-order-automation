import { describe, it, expect } from "vitest";
import { BOT_LIMITS } from "./constants";
import { parseFreeTextOrder, parseQuantityInput } from "./orderParser";
import type { BotMenuItem } from "./types";

const MENU_ITEMS: BotMenuItem[] = [
  {
    id: "item-beef-burger",
    category_id: "cat-burgers",
    price: 65000,
    is_available: true,
    sort_order: 1,
    translations: [
      {
        language: "en",
        name: "Classic Beef Burger",
        description: "Grilled beef patty",
        aliases: ["beef burger", "beef bargar"],
      },
      {
        language: "ar",
        name: "برجر لحم كلاسيك",
        description: "برجر لحم مشوي",
        aliases: ["برجر لحم", "بيف برجر"],
      },
      {
        language: "ur-Latn",
        name: "Beef Burger",
        description: "Juicy beef patty",
        aliases: ["beef bargar", "gosh burger"],
      },
    ],
  },
  {
    id: "item-chicken-burger",
    category_id: "cat-burgers",
    price: 55000,
    is_available: true,
    sort_order: 2,
    translations: [
      {
        language: "en",
        name: "Crispy Chicken Burger",
        description: "Fried chicken fillet",
        aliases: ["chicken burger", "zinger"],
      },
      {
        language: "ar",
        name: "برجر دجاج مقرمش",
        description: "صدر دجاج مقرمش",
        aliases: ["برجر دجاج"],
      },
      {
        language: "ur-Latn",
        name: "Chicken Burger",
        description: "Crispy chicken",
        aliases: ["chicken bargar", "murgh burger"],
      },
    ],
  },
  {
    id: "item-fries",
    category_id: "cat-sides",
    price: 25000,
    is_available: true,
    sort_order: 3,
    translations: [
      {
        language: "en",
        name: "Crispy French Fries",
        description: "Salted potato fries",
        aliases: ["fries", "chips", "french fries"],
      },
      {
        language: "ar",
        name: "بطاطس مقلية",
        description: "بطاطس مقرمشة",
        aliases: ["بطاطس", "فرايز"],
      },
      {
        language: "ur-Latn",
        name: "French Fries",
        description: "Kurkuray fries",
        aliases: ["fries", "chips", "aaloo chips"],
      },
    ],
  },
  {
    id: "item-biryani",
    category_id: "cat-mains",
    price: 58000,
    is_available: true,
    sort_order: 4,
    translations: [
      {
        language: "en",
        name: "Chicken Dum Biryani",
        description: "Aromatic rice",
        aliases: ["biryani", "baryani"],
      },
      {
        language: "ar",
        name: "برياني دجاج",
        description: "أرز بسمتي",
        aliases: ["برياني"],
      },
      {
        language: "ur-Latn",
        name: "Chicken Dum Biryani",
        description: "Dum biryani",
        aliases: ["biryani", "chawal"],
      },
    ],
  },
  {
    id: "item-karahi-soldout",
    category_id: "cat-mains",
    price: 120000,
    is_available: false,
    sort_order: 5,
    translations: [
      {
        language: "en",
        name: "Mutton Karahi",
        description: "Sold out",
        aliases: ["karahi", "karai"],
      },
      {
        language: "ar",
        name: "كراهي لحم",
        description: "غير متوفر",
        aliases: ["كراهي"],
      },
      {
        language: "ur-Latn",
        name: "Mutton Karahi",
        description: "Khatam",
        aliases: ["karahi"],
      },
    ],
  },
];

describe("Order Parser & Quantity Matching", () => {
  describe("parseQuantityInput", () => {
    it("parses Western, Arabic-Indic, and Persian digits", () => {
      expect(parseQuantityInput("4")).toEqual({ status: "valid", qty: 4 });
      expect(parseQuantityInput("٥")).toEqual({ status: "valid", qty: 5 });
      expect(parseQuantityInput("۱۲")).toEqual({ status: "valid", qty: 12 });
    });

    it("parses number words in English, Roman Urdu, and Arabic", () => {
      expect(parseQuantityInput("three")).toEqual({ status: "valid", qty: 3 });
      expect(parseQuantityInput("teen")).toEqual({ status: "valid", qty: 3 });
      expect(parseQuantityInput("ثلاثة")).toEqual({ status: "valid", qty: 3 });
      expect(parseQuantityInput("ek")).toEqual({ status: "valid", qty: 1 });
      expect(parseQuantityInput("واحد")).toEqual({ status: "valid", qty: 1 });
      expect(parseQuantityInput("اثنين")).toEqual({ status: "valid", qty: 2 });
    });

    it("enforces range 1..MAX_QTY_PER_ITEM", () => {
      expect(parseQuantityInput("0")).toEqual({ status: "out_of_range", qty: 0 });
      expect(parseQuantityInput(String(BOT_LIMITS.MAX_QTY_PER_ITEM + 1))).toEqual({
        status: "out_of_range",
        qty: 21,
      });
      expect(parseQuantityInput("abc")).toEqual({ status: "invalid" });
    });
  });

  describe("parseFreeTextOrder", () => {
    it("matches aliases in English, Roman Urdu, and Arabic after normalization", () => {
      expect(parseFreeTextOrder("2 zinger", MENU_ITEMS)).toEqual({
        kind: "matched",
        entries: [{ item: MENU_ITEMS[1], qty: 2 }],
      });

      expect(parseFreeTextOrder("do beef bargar", MENU_ITEMS)).toEqual({
        kind: "matched",
        entries: [{ item: MENU_ITEMS[0], qty: 2 }],
      });

      expect(parseFreeTextOrder("ثلاثة بِرْيَانِيّ", MENU_ITEMS)).toEqual({
        kind: "matched",
        entries: [{ item: MENU_ITEMS[3], qty: 3 }],
      });

      expect(parseFreeTextOrder("٢ بيف برجر", MENU_ITEMS)).toEqual({
        kind: "matched",
        entries: [{ item: MENU_ITEMS[0], qty: 2 }],
      });
    });

    it("parses multiple items in one message across languages", () => {
      const romanUrdu = parseFreeTextOrder("ek beef burger aur do fries", MENU_ITEMS);
      expect(romanUrdu).toEqual({
        kind: "matched",
        entries: [
          { item: MENU_ITEMS[0], qty: 1 },
          { item: MENU_ITEMS[2], qty: 2 },
        ],
      });

      const english = parseFreeTextOrder("two zinger and 3 chips", MENU_ITEMS);
      expect(english).toEqual({
        kind: "matched",
        entries: [
          { item: MENU_ITEMS[1], qty: 2 },
          { item: MENU_ITEMS[2], qty: 3 },
        ],
      });

      const arabic = parseFreeTextOrder("واحد برجر لحم و اثنين بطاطس", MENU_ITEMS);
      expect(arabic).toEqual({
        kind: "matched",
        entries: [
          { item: MENU_ITEMS[0], qty: 1 },
          { item: MENU_ITEMS[2], qty: 2 },
        ],
      });
    });

    it("returns ambiguous candidates when multiple items could match (never guesses)", () => {
      const result = parseFreeTextOrder("2 burger", MENU_ITEMS);
      expect(result.kind).toBe("ambiguous");
      if (result.kind === "ambiguous") {
        expect(result.qty).toBe(2);
        expect(result.explicitQty).toBe(true);
        expect(result.candidates.map((c) => c.id)).toEqual([
          "item-beef-burger",
          "item-chicken-burger",
        ]);
      }
    });

    it("detects unavailable items without adding them", () => {
      const result = parseFreeTextOrder("1 karahi", MENU_ITEMS);
      expect(result).toEqual({
        kind: "unavailable",
        item: MENU_ITEMS[4],
      });
    });

    it("returns no_match when nothing matches", () => {
      expect(parseFreeTextOrder("pizza margherita", MENU_ITEMS)).toMatchObject({
        kind: "no_match",
      });
    });

    it("rejects quantities exceeding MAX_QTY_PER_ITEM", () => {
      expect(parseFreeTextOrder("25 fries", MENU_ITEMS)).toEqual({
        kind: "invalid_qty",
        qty: 25,
      });
    });
  });
});
