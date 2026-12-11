import { describe, it, expect } from "vitest";
import { detectBotCommand, normalizeBotInput } from "./normalize";

describe("Text Normalization Module (normalizeBotInput)", () => {
  it("handles null, undefined, empty, and whitespace-only inputs", () => {
    expect(normalizeBotInput(null)).toBe("");
    expect(normalizeBotInput(undefined)).toBe("");
    expect(normalizeBotInput("")).toBe("");
    expect(normalizeBotInput("   \t\n  ")).toBe("");
  });

  it("lowercases, trims, and collapses extra spaces", () => {
    expect(normalizeBotInput("   CHICKEN   Dum   BiRyAnI   ")).toBe("chicken dum biryani");
  });

  it("strips Latin accents and diacritics", () => {
    expect(normalizeBotInput("Café Crème Brûlée jalapeño")).toBe("cafe creme brulee jalapeno");
    expect(normalizeBotInput("Mént Lémonádé")).toBe("ment lemonade");
  });

  it("strips Arabic diacritics (tashkeel) and tatweel", () => {
    expect(normalizeBotInput("بِرْيَانِيّ الدَّجَاجِ")).toBe("برياني الدجاج");
    expect(normalizeBotInput("كــــباب مـشـــوي")).toBe("كباب مشوي");
  });

  it("unifies Arabic alef variants, alef maqsura (ى -> ي), and ta marbuta (ة -> ه)", () => {
    expect(normalizeBotInput("أرز إكسترا آيس كريم ٱلشاي")).toBe("ارز اكسترا ايس كريم الشاي");
    expect(normalizeBotInput("شاورما مقلى على الفحم")).toBe("شاورما مقلي علي الفحم");
    expect(normalizeBotInput("شوربة دجاج وقهوة عربية")).toBe("شوربه دجاج وقهوه عربيه");
  });

  it("converts Arabic-Indic (٠-٩) and Persian (۰-۹) digits to Western 0-9", () => {
    expect(normalizeBotInput("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(normalizeBotInput("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(normalizeBotInput("٢ برياني و ۳ نان")).toBe("2 برياني و 3 نان");
  });

  it("removes ASCII and Arabic punctuation cleanly", () => {
    expect(normalizeBotInput("Hello! Chicken-Biryani, (half) / extra?")).toBe(
      "hello chicken biryani half extra"
    );
    expect(normalizeBotInput("مرحباً، أريد ٢ برياني؟ شكراً؛")).toBe("مرحبا اريد 2 برياني شكرا");
  });

  it("detects global commands in English, Arabic, and Roman Urdu", () => {
    expect(detectBotCommand("  LANGUAGE! ")).toBe("language");
    expect(detectBotCommand("Zaban")).toBe("language");
    expect(detectBotCommand("اللّغة")).toBe("language");

    expect(detectBotCommand("menu")).toBe("menu");
    expect(detectBotCommand("Fehrist")).toBe("menu");
    expect(detectBotCommand("القائمة")).toBe("menu");

    expect(detectBotCommand("Cancel")).toBe("cancel");
    expect(detectBotCommand("khatam")).toBe("cancel");
    expect(detectBotCommand("إلغاء")).toBe("cancel");

    expect(detectBotCommand("Talk to agent")).toBe("agent");
    expect(detectBotCommand("numainda")).toBe("agent");
    expect(detectBotCommand("موظف")).toBe("agent");
  });
});
