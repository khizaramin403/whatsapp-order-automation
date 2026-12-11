import en from "./en.json";
import ar from "./ar.json";
import urLatn from "./ur-Latn.json";

export type BotLanguage = "en" | "ar" | "ur-Latn";
export type BotTranslationKey = keyof typeof en;

const catalogs: Record<BotLanguage, Record<BotTranslationKey, string>> = {
  en,
  ar,
  "ur-Latn": urLatn,
};

export function normalizeBotLanguage(language: string | null | undefined): BotLanguage {
  if (language === "ar" || language === "ur-Latn" || language === "en") {
    return language;
  }
  return "en";
}

/**
 * Translate a bot message key with optional {{param}} interpolation.
 * Falls back to English if a key is missing in the target language.
 */
export function t(
  language: string | null | undefined,
  key: BotTranslationKey,
  params?: Record<string, string | number>
): string {
  const lang = normalizeBotLanguage(language);
  let template = catalogs[lang][key] ?? catalogs.en[key] ?? key;

  if (params) {
    for (const [paramKey, paramValue] of Object.entries(params)) {
      template = template.replace(new RegExp(`\\{\\{${paramKey}\\}\\}`, "g"), String(paramValue));
    }
  }

  return template;
}

export interface HotelBotOverrides {
  name: string;
  payment_account?: string | null;
  bot_welcome_en?: string | null;
  bot_welcome_ar?: string | null;
  bot_welcome_ur?: string | null;
  bot_payment_en?: string | null;
  bot_payment_ar?: string | null;
  bot_payment_ur?: string | null;
}

/**
 * Resolve per-hotel welcome or payment text override for the customer's language,
 * falling back to the default translated bot catalog.
 */
export function getHotelBotOverrideText(
  language: string | null | undefined,
  kind: "welcome" | "payment",
  hotel: HotelBotOverrides
): string {
  const lang = normalizeBotLanguage(language);

  if (kind === "welcome") {
    const override =
      lang === "ar"
        ? hotel.bot_welcome_ar
        : lang === "ur-Latn"
          ? hotel.bot_welcome_ur
          : hotel.bot_welcome_en;

    if (override && override.trim().length > 0) {
      return override.trim();
    }
    return t(lang, "welcome.default", { hotelName: hotel.name });
  }

  const override =
    lang === "ar"
      ? hotel.bot_payment_ar
      : lang === "ur-Latn"
        ? hotel.bot_payment_ur
        : hotel.bot_payment_en;

  if (override && override.trim().length > 0) {
    return override.trim();
  }
  return t(lang, "payment.default", { account: hotel.payment_account ?? "" });
}
