import { formatMoney } from "@app/shared";
import { WHATSAPP_LIMITS } from "../whatsapp/constants";
import { truncateWhatsappText } from "../whatsapp/metaClient";
import type { ListRowOption, ListSectionOption } from "../whatsapp/client.interface";
import { BotLanguage, t } from "./i18n";
import type { BotMenuCategory, BotMenuItem, BotOutboundAction, MenuTranslationRecord } from "./types";

export const BOT_COMMAND_IDS = {
  LANG_EN: "lang_en",
  LANG_UR: "lang_ur",
  LANG_AR: "lang_ar",
  CMD_CANCEL: "cmd_cancel",
  CMD_AGENT: "cmd_agent",
  CMD_CATEGORIES: "cmd_categories",
  CAT_PREFIX: "cat:",
  ITEM_PREFIX: "item:",
  PAGE_CAT_PREFIX: "page:cat:",
  PAGE_ITEM_PREFIX: "page:item:",
  QTY_PREFIX: "qty:",
  CART_ADD_MORE: "cart:add_more",
  CART_CONFIRM: "cart:confirm",
  CART_CANCEL: "cart:cancel",
  CART_CLEAR: "cart:clear",
  CART_SUMMARY: "cart:summary",
  CART_REMOVE_PREFIX: "cart_remove:",
  CAND_PREFIX: "cand:",
  ORDER_TYPE_DELIVERY: "order_type:delivery",
  ORDER_TYPE_DINE_IN: "order_type:dine_in",
  ADDR_REUSE: "addr:reuse",
  ADDR_NEW: "addr:new",
  ADDR_SKIP: "addr:skip",
  PAY_COD: "pay:cod",
  PAY_ONLINE: "pay:online",
  COD_CONFIRM: "cod:confirm",
} as const;

/**
 * Resolve translation in customer's language with fallback to English ("en"),
 * then first available translation if English is absent.
 */
export function resolveTranslation(
  translations: MenuTranslationRecord[],
  language: BotLanguage,
  fallbackName: string
): { name: string; description: string | null } {
  const exact = translations.find((tr) => tr.language === language);
  if (exact) {
    return { name: exact.name, description: exact.description };
  }

  const english = translations.find((tr) => tr.language === "en");
  if (english) {
    return { name: english.name, description: english.description };
  }

  const first = translations[0];
  if (first) {
    return { name: first.name, description: first.description };
  }

  return { name: fallbackName, description: null };
}

function buildOptionsRows(language: BotLanguage, includeBackToCategories: boolean): ListRowOption[] {
  const rows: ListRowOption[] = [];
  if (includeBackToCategories) {
    rows.push({
      id: BOT_COMMAND_IDS.CMD_CATEGORIES,
      title: truncateWhatsappText(
        t(language, "actions.backToCategories"),
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      ),
      description: truncateWhatsappText(
        t(language, "menu.backToCategoriesDesc"),
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    });
  }

  rows.push(
    {
      id: BOT_COMMAND_IDS.CMD_CANCEL,
      title: truncateWhatsappText(
        t(language, "actions.cancel"),
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      ),
      description: truncateWhatsappText(
        t(language, "actions.cancelDesc"),
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    },
    {
      id: BOT_COMMAND_IDS.CMD_AGENT,
      title: truncateWhatsappText(
        t(language, "actions.talkToAgent"),
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      ),
      description: truncateWhatsappText(
        t(language, "actions.talkToAgentDesc"),
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    }
  );

  return rows;
}

/**
 * Build interactive categories list respecting Meta's 10-row maximum.
 */
export function buildCategoriesListAction(
  categories: BotMenuCategory[],
  language: BotLanguage,
  offset = 0
): BotOutboundAction {
  const sorted = [...categories].sort((a, b) => a.sort_order - b.sort_order);

  if (sorted.length === 0) {
    return {
      type: "send_text",
      body: t(language, "menu.emptyCategories"),
    };
  }

  const optionRows = buildOptionsRows(language, false); // 2 rows: Cancel, Talk to agent
  const maxWithoutPaging = WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL - optionRows.length; // 8
  const needsPagination = sorted.length > maxWithoutPaging;
  const pageSize = needsPagination ? maxWithoutPaging - 1 : maxWithoutPaging; // 7 if paged, 8 if fits
  const safeOffset = offset >= 0 && offset < sorted.length ? offset : 0;
  const pageSlice = sorted.slice(safeOffset, safeOffset + pageSize);
  const hasMore = safeOffset + pageSize < sorted.length;

  const categoryRows: ListRowOption[] = pageSlice.map((cat) => {
    const trans = resolveTranslation(cat.translations, language, "Category");
    return {
      id: `${BOT_COMMAND_IDS.CAT_PREFIX}${cat.id}`,
      title: truncateWhatsappText(trans.name, WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS),
      ...(trans.description
        ? {
            description: truncateWhatsappText(
              trans.description,
              WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
            ),
          }
        : {}),
    };
  });

  if (hasMore) {
    categoryRows.push({
      id: `${BOT_COMMAND_IDS.PAGE_CAT_PREFIX}${safeOffset + pageSize}`,
      title: truncateWhatsappText(
        t(language, "actions.nextPage"),
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      ),
      description: truncateWhatsappText(
        t(language, "menu.nextCategoriesDesc"),
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    });
  }

  const sections: ListSectionOption[] = [
    {
      title: truncateWhatsappText(
        t(language, "menu.categoriesSection"),
        WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
      ),
      rows: categoryRows,
    },
    {
      title: truncateWhatsappText(
        t(language, "menu.optionsSection"),
        WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
      ),
      rows: optionRows,
    },
  ];

  return {
    type: "send_list",
    body: t(language, "menu.categoriesBody"),
    buttonText: t(language, "menu.categoriesButton"),
    sections,
  };
}

/**
 * Build interactive items list for a chosen category:
 * - Filters out unavailable items (`is_available === false`)
 * - Formats prices with Intl via @app/shared `formatMoney`
 * - Uses customer's language with fallback to English
 * - Adds "Next page" row when items exceed page budget (10 total rows max)
 */
export function buildCategoryItemsActions(params: {
  categories: BotMenuCategory[];
  items: BotMenuItem[];
  categoryId: string;
  currency: string;
  language: BotLanguage;
  offset?: number;
}): BotOutboundAction[] {
  const { categories, items, categoryId, currency, language, offset = 0 } = params;
  const category = categories.find((c) => c.id === categoryId);
  if (!category) {
    return [buildCategoriesListAction(categories, language, 0)];
  }

  const categoryTrans = resolveTranslation(category.translations, language, "Category");
  const availableItems = items
    .filter((item) => item.category_id === categoryId && item.is_available)
    .sort((a, b) => a.sort_order - b.sort_order);

  if (availableItems.length === 0) {
    return [
      {
        type: "send_text",
        body: t(language, "menu.emptyCategoryItems", { categoryName: categoryTrans.name }),
      },
      buildCategoriesListAction(categories, language, 0),
    ];
  }

  const optionRows = buildOptionsRows(language, true); // 3 rows: All categories, Cancel, Talk to agent
  const maxWithoutPaging = WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL - optionRows.length; // 7
  const needsPagination = availableItems.length > maxWithoutPaging;
  const pageSize = needsPagination ? maxWithoutPaging - 1 : maxWithoutPaging; // 6 if paged, 7 if fits
  const safeOffset = offset >= 0 && offset < availableItems.length ? offset : 0;
  const pageSlice = availableItems.slice(safeOffset, safeOffset + pageSize);
  const hasMore = safeOffset + pageSize < availableItems.length;

  const itemRows: ListRowOption[] = pageSlice.map((item) => {
    const trans = resolveTranslation(item.translations, language, "Item");
    const priceFormatted = formatMoney(item.price, currency);
    const descText = trans.description ? `${priceFormatted} - ${trans.description}` : priceFormatted;

    return {
      id: `${BOT_COMMAND_IDS.ITEM_PREFIX}${item.id}`,
      title: truncateWhatsappText(trans.name, WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS),
      description: truncateWhatsappText(
        descText,
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    };
  });

  if (hasMore) {
    itemRows.push({
      id: `${BOT_COMMAND_IDS.PAGE_ITEM_PREFIX}${categoryId}:${safeOffset + pageSize}`,
      title: truncateWhatsappText(
        t(language, "actions.nextPage"),
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      ),
      description: truncateWhatsappText(
        t(language, "menu.nextPageDesc"),
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    });
  }

  const sections: ListSectionOption[] = [
    {
      title: truncateWhatsappText(
        categoryTrans.name,
        WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
      ),
      rows: itemRows,
    },
    {
      title: truncateWhatsappText(
        t(language, "menu.optionsSection"),
        WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
      ),
      rows: optionRows,
    },
  ];

  return [
    {
      type: "send_list",
      body: t(language, "menu.itemsBody", { categoryName: categoryTrans.name }),
      buttonText: t(language, "menu.itemsButton"),
      sections,
    },
  ];
}
