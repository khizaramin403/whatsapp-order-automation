import { BOT_LIMITS } from "./constants";
import { normalizeBotInput } from "./normalize";
import type { BotCartItem, BotMenuItem } from "./types";

const SINGLE_NUMBER_WORDS: Record<string, number> = {
  // English
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,

  // Roman Urdu
  ek: 1,
  aik: 1,
  ik: 1,
  do: 2,
  teen: 3,
  tin: 3,
  chaar: 4,
  char: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  che: 6,
  chhay: 6,
  chey: 6,
  saat: 7,
  sat: 7,
  aath: 8,
  ath: 8,
  nau: 9,
  nou: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  terah: 13,
  chaudah: 14,
  pandrah: 15,
  solah: 16,
  satrah: 17,
  atharah: 18,
  unnees: 19,
  bees: 20,

  // Arabic (normalized forms: ة->ه, أ/إ->ا, ى->ي)
  واحد: 1,
  واحده: 1,
  حبه: 1,
  اثنين: 2,
  اثنان: 2,
  تنين: 2,
  حبتين: 2,
  ثلاث: 3,
  ثلاثه: 3,
  تلاته: 3,
  اربع: 4,
  اربعه: 4,
  خمس: 5,
  خمسه: 5,
  ست: 6,
  سته: 6,
  سبع: 7,
  سبعه: 7,
  ثمان: 8,
  ثماني: 8,
  ثمانيه: 8,
  تسع: 9,
  تسعه: 9,
  عشر: 10,
  عشره: 10,
  عشرون: 20,
  عشرين: 20,
};

const TWO_WORD_NUMBER_WORDS: Record<string, number> = {
  "احد عشر": 11,
  "احدي عشر": 11,
  "اثنا عشر": 12,
  "اثني عشر": 12,
  "ثلاثه عشر": 13,
  "اربعه عشر": 14,
  "خمسه عشر": 15,
  "سته عشر": 16,
  "سبعه عشر": 17,
  "ثمانيه عشر": 18,
  "تسعه عشر": 19,
};

const POLITE_FILLER_TOKENS = new Set([
  "please",
  "pls",
  "plz",
  "want",
  "order",
  "give",
  "me",
  "send",
  "need",
  "mujhe",
  "mujhko",
  "chahiye",
  "chahye",
  "chahie",
  "dena",
  "dedo",
  "bhai",
  "karo",
  "karden",
  "abgha",
  "ابغي",
  "ابي",
  "اريد",
  "عطني",
  "اعطني",
  "لو",
  "سمحت",
  "من",
  "فضلك",
  "ممكن",
]);

const CONJUNCTION_TOKENS = new Set(["and", "aur", "اور", "و", "plus", "bhi", "مع"]);

export type QuantityParseResult =
  | { status: "valid"; qty: number }
  | { status: "out_of_range"; qty: number }
  | { status: "invalid" };

function parseSingleNumberToken(token: string): number | null {
  if (/^\d+$/.test(token)) {
    return Number.parseInt(token, 10);
  }
  return SINGLE_NUMBER_WORDS[token] ?? null;
}

/**
 * Parse a standalone quantity reply (digits in Western/Arabic-Indic/Persian or number words).
 */
export function parseQuantityInput(rawText: string | null | undefined): QuantityParseResult {
  const normalized = normalizeBotInput(rawText);
  if (!normalized) return { status: "invalid" };

  let qty: number | null = TWO_WORD_NUMBER_WORDS[normalized] ?? null;
  if (qty === null && !normalized.includes(" ")) {
    qty = parseSingleNumberToken(normalized);
  }

  if (qty === null || !Number.isFinite(qty)) {
    return { status: "invalid" };
  }

  if (qty < 1 || qty > BOT_LIMITS.MAX_QTY_PER_ITEM) {
    return { status: "out_of_range", qty };
  }

  return { status: "valid", qty };
}

function getNormalizedSearchStrings(item: BotMenuItem): string[] {
  const strings: string[] = [];
  for (const tr of item.translations) {
    const name = normalizeBotInput(tr.name);
    if (name) strings.push(name);
    for (const alias of tr.aliases) {
      const normAlias = normalizeBotInput(alias);
      if (normAlias) strings.push(normAlias);
    }
  }
  return Array.from(new Set(strings));
}

type ItemMatchResult =
  | { kind: "matched"; item: BotMenuItem }
  | { kind: "ambiguous"; candidates: BotMenuItem[] }
  | { kind: "unavailable"; item: BotMenuItem }
  | { kind: "no_match" };

export function matchMenuItemsByQuery(query: string, menuItems: BotMenuItem[]): ItemMatchResult {
  const normQuery = normalizeBotInput(query);
  if (!normQuery || normQuery.length < 2) {
    return { kind: "no_match" };
  }

  // Pass 1: Exact normalized name or alias match
  const exactAvailable: BotMenuItem[] = [];
  const exactUnavailable: BotMenuItem[] = [];

  for (const item of menuItems) {
    const searchStrings = getNormalizedSearchStrings(item);
    if (searchStrings.includes(normQuery)) {
      if (item.is_available) {
        exactAvailable.push(item);
      } else {
        exactUnavailable.push(item);
      }
    }
  }

  if (exactAvailable.length === 1) {
    return { kind: "matched", item: exactAvailable[0] };
  }
  if (exactAvailable.length > 1) {
    return { kind: "ambiguous", candidates: exactAvailable };
  }
  if (exactUnavailable.length > 0) {
    return { kind: "unavailable", item: exactUnavailable[0] };
  }

  // Pass 2: Token-based / substring match
  const queryTokens = normQuery.split(" ").filter(Boolean);
  const partialAvailable: BotMenuItem[] = [];
  const partialUnavailable: BotMenuItem[] = [];

  for (const item of menuItems) {
    const searchStrings = getNormalizedSearchStrings(item);
    const matches = searchStrings.some((cand) => {
      const candTokens = cand.split(" ").filter(Boolean);
      const allTokensPresent = queryTokens.every(
        (qt) => candTokens.includes(qt) || (qt.length >= 4 && cand.includes(qt))
      );
      return allTokensPresent;
    });

    if (matches) {
      if (item.is_available) {
        partialAvailable.push(item);
      } else {
        partialUnavailable.push(item);
      }
    }
  }

  if (partialAvailable.length === 1) {
    return { kind: "matched", item: partialAvailable[0] };
  }
  if (partialAvailable.length > 1) {
    return { kind: "ambiguous", candidates: partialAvailable };
  }
  if (partialUnavailable.length > 0) {
    return { kind: "unavailable", item: partialUnavailable[0] };
  }

  return { kind: "no_match" };
}

function splitNormalizedOnConjunctions(normalizedChunk: string): string[] {
  const tokens = normalizedChunk.split(" ").filter(Boolean);
  const clauses: string[] = [];
  let current: string[] = [];

  for (const token of tokens) {
    if (CONJUNCTION_TOKENS.has(token)) {
      if (current.length > 0) {
        clauses.push(current.join(" "));
        current = [];
      }
    } else {
      current.push(token);
    }
  }

  if (current.length > 0) {
    clauses.push(current.join(" "));
  }

  return clauses;
}

function parseClauseQuantityAndQuery(normalizedClause: string): {
  qty: number;
  explicitQty: boolean;
  query: string;
} {
  // Handle "2x biryani" or "biryani x2"
  const prepped = normalizedClause
    .replace(/\b(\d+)\s*x\b/g, "$1")
    .replace(/\bx\s*(\d+)\b/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  let tokens = prepped.split(" ").filter(Boolean);

  // Strip leading polite filler tokens
  while (tokens.length > 1 && POLITE_FILLER_TOKENS.has(tokens[0])) {
    tokens = tokens.slice(1);
  }
  if (tokens.length >= 2 && tokens[0] === "i" && tokens[1] === "want") {
    tokens = tokens.slice(2);
  }
  // Strip trailing polite filler tokens
  while (tokens.length > 1 && POLITE_FILLER_TOKENS.has(tokens[tokens.length - 1])) {
    tokens = tokens.slice(0, -1);
  }

  if (tokens.length === 0) {
    return { qty: 1, explicitQty: false, query: "" };
  }

  // Check leading 2-word Arabic number (e.g. "احد عشر")
  if (tokens.length >= 3) {
    const twoWord = `${tokens[0]} ${tokens[1]}`;
    if (TWO_WORD_NUMBER_WORDS[twoWord] !== undefined) {
      return {
        qty: TWO_WORD_NUMBER_WORDS[twoWord],
        explicitQty: true,
        query: tokens.slice(2).join(" "),
      };
    }
  }

  // Check leading single-token quantity (or "a" / "an" prefix)
  if (tokens.length >= 2) {
    if (tokens[0] === "a" || tokens[0] === "an") {
      return {
        qty: 1,
        explicitQty: true,
        query: tokens.slice(1).join(" "),
      };
    }
    const leadQty = parseSingleNumberToken(tokens[0]);
    if (leadQty !== null) {
      return {
        qty: leadQty,
        explicitQty: true,
        query: tokens.slice(1).join(" "),
      };
    }
  }

  // Check trailing quantity (e.g. "chicken biryani 2")
  if (tokens.length >= 2) {
    const trailQty = parseSingleNumberToken(tokens[tokens.length - 1]);
    if (trailQty !== null) {
      return {
        qty: trailQty,
        explicitQty: true,
        query: tokens.slice(0, -1).join(" "),
      };
    }
  }

  return {
    qty: 1,
    explicitQty: false,
    query: tokens.join(" "),
  };
}

export type FreeTextOrderParseOutcome =
  | {
      kind: "matched";
      entries: Array<{ item: BotMenuItem; qty: number }>;
    }
  | {
      kind: "ambiguous";
      candidates: BotMenuItem[];
      qty: number;
      explicitQty: boolean;
      query: string;
    }
  | {
      kind: "unavailable";
      item: BotMenuItem;
    }
  | {
      kind: "invalid_qty";
      qty: number;
    }
  | {
      kind: "no_match";
      query: string;
    };

/**
 * Parse a free-text order message (single or multiple items) across English, Arabic, and Roman Urdu.
 * Never adds anything when any part is ambiguous, unavailable, or unmatched.
 */
export function parseFreeTextOrder(
  rawText: string | null | undefined,
  menuItems: BotMenuItem[]
): FreeTextOrderParseOutcome {
  if (!rawText || !rawText.trim()) {
    return { kind: "no_match", query: "" };
  }

  // Pre-split on explicit separators before punctuation stripping
  const roughChunks = rawText
    .split(/[,;\n+&]+/)
    .map((c) => normalizeBotInput(c))
    .filter(Boolean);

  if (roughChunks.length === 0) {
    return { kind: "no_match", query: "" };
  }

  const clauses: string[] = [];
  for (const chunk of roughChunks) {
    // Check if the chunk as-is (without conjunction splitting) clearly matches an item (e.g. "Fish and Chips")
    const parsedWhole = parseClauseQuantityAndQuery(chunk);
    const wholeMatch = parsedWhole.query
      ? matchMenuItemsByQuery(parsedWhole.query, menuItems)
      : { kind: "no_match" as const };

    if (wholeMatch.kind === "matched" || wholeMatch.kind === "unavailable") {
      clauses.push(chunk);
    } else {
      clauses.push(...splitNormalizedOnConjunctions(chunk));
    }
  }

  const matchedEntries: Array<{ item: BotMenuItem; qty: number }> = [];
  let firstAmbiguous: {
    candidates: BotMenuItem[];
    qty: number;
    explicitQty: boolean;
    query: string;
  } | null = null;

  for (const clause of clauses) {
    const { qty, explicitQty, query } = parseClauseQuantityAndQuery(clause);

    if (qty < 1 || qty > BOT_LIMITS.MAX_QTY_PER_ITEM) {
      return { kind: "invalid_qty", qty };
    }

    if (!query) {
      return { kind: "no_match", query: rawText.trim() };
    }

    const match = matchMenuItemsByQuery(query, menuItems);

    if (match.kind === "unavailable") {
      return { kind: "unavailable", item: match.item };
    }

    if (match.kind === "no_match") {
      return { kind: "no_match", query };
    }

    if (match.kind === "ambiguous") {
      if (!firstAmbiguous) {
        firstAmbiguous = {
          candidates: match.candidates,
          qty,
          explicitQty,
          query,
        };
      }
      continue;
    }

    matchedEntries.push({ item: match.item, qty });
  }

  if (firstAmbiguous) {
    return {
      kind: "ambiguous",
      ...firstAmbiguous,
    };
  }

  if (matchedEntries.length === 0) {
    return { kind: "no_match", query: rawText.trim() };
  }

  return { kind: "matched", entries: matchedEntries };
}

export type CartEditCommand =
  | { kind: "clear" }
  | { kind: "open_edit_list" }
  | { kind: "remove_item"; menuItemId: string }
  | { kind: "remove_not_found"; query: string }
  | { kind: "confirm" }
  | { kind: "add_more" };

const CLEAR_COMMANDS = new Set(
  [
    "clear",
    "clear cart",
    "empty",
    "empty cart",
    "saaf",
    "cart saaf",
    "khali",
    "cart khali",
    "sab hatao",
    "مسح",
    "مسح السلة",
    "تفريغ",
    "تفريغ السلة",
    "حذف الكل",
  ].map((w) => normalizeBotInput(w))
);

const EDIT_ONLY_COMMANDS = new Set(
  ["edit", "edit cart", "remove", "delete", "hatao", "nikalo", "حذف", "احذف", "ازالة", "تعديل", "تعديل السلة"].map(
    (w) => normalizeBotInput(w)
  )
);

const CONFIRM_COMMANDS = new Set(
  [
    "confirm",
    "confirm order",
    "checkout",
    "done",
    "order confirm",
    "pakka",
    "تأكيد",
    "تأكيد الطلب",
    "تاكيد",
  ].map((w) => normalizeBotInput(w))
);

const ADD_MORE_COMMANDS = new Set(
  ["add more", "more", "aur", "aur mangwayen", "إضافة المزيد", "اضافة المزيد", "المزيد"].map((w) =>
    normalizeBotInput(w)
  )
);

const REMOVE_PREFIXES = ["remove ", "delete ", "hatao ", "nikalo ", "احذف ", "حذف ", "ازاله "].map(
  (p) => normalizeBotInput(p) + " "
);

/**
 * Parse cart-editing or cart-action typed commands in English, Arabic, and Roman Urdu.
 */
export function parseCartCommand(
  rawText: string | null | undefined,
  cartItems: BotCartItem[],
  menuItems: BotMenuItem[]
): CartEditCommand | null {
  const norm = normalizeBotInput(rawText);
  if (!norm) return null;

  if (CLEAR_COMMANDS.has(norm)) {
    return { kind: "clear" };
  }

  if (EDIT_ONLY_COMMANDS.has(norm)) {
    return { kind: "open_edit_list" };
  }

  if (CONFIRM_COMMANDS.has(norm)) {
    return { kind: "confirm" };
  }

  if (ADD_MORE_COMMANDS.has(norm)) {
    return { kind: "add_more" };
  }

  for (const prefix of REMOVE_PREFIXES) {
    if (norm.startsWith(prefix)) {
      const targetQuery = norm.slice(prefix.length).trim();
      if (!targetQuery) {
        return { kind: "open_edit_list" };
      }
      const cartMenuIds = new Set(cartItems.map((c) => c.menuItemId));
      const cartMenuItems = menuItems.filter((m) => cartMenuIds.has(m.id));
      const match = matchMenuItemsByQuery(targetQuery, cartMenuItems);

      if (match.kind === "matched") {
        return { kind: "remove_item", menuItemId: match.item.id };
      }
      if (match.kind === "ambiguous") {
        return { kind: "open_edit_list" };
      }
      return { kind: "remove_not_found", query: targetQuery };
    }
  }

  return null;
}
