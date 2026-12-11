const ARABIC_INDIC_ZERO = 0x0660;
const EXT_ARABIC_INDIC_ZERO = 0x06f0;

/**
 * Normalize customer free-text input across English, Arabic, and Roman Urdu:
 * - Convert Arabic-Indic (٠-٩) and Persian (۰-۹) digits to 0-9
 * - Decompose Unicode compatibility/combining marks (NFKD)
 * - Strip Latin accents, Arabic diacritics (tashkeel), Quranic marks, and tatweel (ـ)
 * - Unify Arabic letter variants (alef forms آ/أ/إ/ٱ -> ا, alef maqsura ى -> ي, ta marbuta ة -> ه)
 * - Remove punctuation while preserving Unicode letters, numbers, and spaces
 * - Lowercase, trim, and collapse spaces
 */
export function normalizeBotInput(input: string | null | undefined): string {
  if (!input) return "";

  const out = input
    // Convert Arabic-Indic digits ٠-٩
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - ARABIC_INDIC_ZERO))
    // Convert Persian / Extended Arabic-Indic digits ۰-۹
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - EXT_ARABIC_INDIC_ZERO))
    // Decompose accented Latin letters and Hamza-combined Arabic letters (أ إ آ ئ ؤ)
    .normalize("NFKD")
    // Strip Latin combining accents, Arabic tashkeel/diacritics, Quranic marks, and tatweel (ـ)
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
    // Unify Arabic letter variants
    .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627") // آ أ إ ٱ -> ا
    .replace(/\u0629/g, "\u0647") // ة -> ه
    .replace(/\u0649/g, "\u064A") // ى -> ي
    // Remove all punctuation / symbols while keeping Unicode letters, numbers, and whitespace
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

  return out;
}

export type BotGlobalCommand = "language" | "menu" | "cancel" | "agent" | "bot";

function buildCommandSet(words: string[]): Set<string> {
  return new Set(words.map((w) => normalizeBotInput(w)).filter(Boolean));
}

const LANGUAGE_COMMANDS = buildCommandSet([
  "language",
  "lang",
  "change language",
  "zaban",
  "zuban",
  "zabaan",
  "zaban badlo",
  "لغة",
  "اللغة",
  "تغيير اللغة",
]);

const MENU_COMMANDS = buildCommandSet([
  "menu",
  "show menu",
  "categories",
  "minu",
  "fehrist",
  "قائمة",
  "القائمة",
  "منيو",
  "المينيو",
  "المنيو",
]);

const CANCEL_COMMANDS = buildCommandSet([
  "cancel",
  "stop",
  "reset",
  "restart",
  "exit",
  "khatam",
  "mansookh",
  "إلغاء",
  "إلغاء الطلب",
  "ألغي",
  "توقف",
]);

const AGENT_COMMANDS = buildCommandSet([
  "agent",
  "human",
  "support",
  "talk to agent",
  "representative",
  "numainda",
  "numaenda",
  "insaan",
  "baat karo",
  "موظف",
  "خدمة العملاء",
  "التحدث مع موظف",
  "تحدث مع موظف",
  "اكلم موظف",
  "بشري",
]);

const BOT_COMMANDS = buildCommandSet([
  "bot",
  "resume bot",
  "bot wapas",
  "بوت",
  "روبوت",
  "العودة للبوت",
]);

export function detectBotCommand(rawText: string | null | undefined): BotGlobalCommand | null {
  const normalized = normalizeBotInput(rawText);
  if (!normalized) return null;

  if (CANCEL_COMMANDS.has(normalized)) return "cancel";
  if (AGENT_COMMANDS.has(normalized)) return "agent";
  if (LANGUAGE_COMMANDS.has(normalized)) return "language";
  if (MENU_COMMANDS.has(normalized)) return "menu";
  if (BOT_COMMANDS.has(normalized)) return "bot";

  return null;
}
