import { formatMoney } from "@app/shared";
import type { ListRowOption } from "../whatsapp/client.interface";
import { WHATSAPP_LIMITS } from "../whatsapp/constants";
import { truncateWhatsappText } from "../whatsapp/metaClient";
import { BOT_LIMITS } from "./constants";
import { BotLanguage, t } from "./i18n";
import { BOT_COMMAND_IDS, resolveTranslation } from "./menuBuilder";
import type { BotCart, BotCartItem, BotMenuItem, BotOutboundAction } from "./types";

export function parseCart(raw: unknown): BotCart {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { items: [] };
  }
  const obj = raw as { items?: unknown };
  if (!Array.isArray(obj.items)) {
    return { items: [] };
  }

  const validItems: BotCartItem[] = [];
  for (const entry of obj.items) {
    if (
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as BotCartItem).menuItemId === "string" &&
      typeof (entry as BotCartItem).qty === "number" &&
      Number.isInteger((entry as BotCartItem).qty) &&
      (entry as BotCartItem).qty > 0
    ) {
      validItems.push({
        menuItemId: (entry as BotCartItem).menuItemId,
        qty: (entry as BotCartItem).qty,
      });
    }
  }

  return { items: validItems };
}

export function tryAddEntriesToCart(
  cart: BotCart,
  entries: Array<{ item: BotMenuItem; qty: number }>,
  maxQtyPerItem: number = BOT_LIMITS.MAX_QTY_PER_ITEM
):
  | { ok: true; cart: BotCart }
  | { ok: false; item: BotMenuItem; currentQty: number } {
  const nextMap = new Map<string, number>();
  for (const existing of cart.items) {
    nextMap.set(existing.menuItemId, existing.qty);
  }

  for (const { item, qty } of entries) {
    const current = nextMap.get(item.id) ?? 0;
    const updated = current + qty;
    if (updated > maxQtyPerItem) {
      return { ok: false, item, currentQty: current };
    }
    nextMap.set(item.id, updated);
  }

  return {
    ok: true,
    cart: {
      items: Array.from(nextMap.entries()).map(([menuItemId, qty]) => ({
        menuItemId,
        qty,
      })),
    },
  };
}

export function removeItemFromCart(cart: BotCart, menuItemId: string): BotCart {
  return {
    items: cart.items.filter((entry) => entry.menuItemId !== menuItemId),
  };
}

export function calculateCartSubtotal(cart: BotCart, menuItems: BotMenuItem[]): number {
  const itemMap = new Map(menuItems.map((m) => [m.id, m]));
  let subtotal = 0;
  for (const entry of cart.items) {
    const item = itemMap.get(entry.menuItemId);
    if (item) {
      subtotal += item.price * entry.qty;
    }
  }
  return subtotal;
}

export function buildQuantityPromptAction(
  item: BotMenuItem,
  currency: string,
  language: BotLanguage
): BotOutboundAction {
  const trans = resolveTranslation(item.translations, language, "Item");
  const price = formatMoney(item.price, currency);

  return {
    type: "send_buttons",
    body: t(language, "cart.askQty", {
      itemName: trans.name,
      price,
      maxQty: BOT_LIMITS.MAX_QTY_PER_ITEM,
    }),
    buttons: [
      { id: `${BOT_COMMAND_IDS.QTY_PREFIX}1`, title: "1" },
      { id: `${BOT_COMMAND_IDS.QTY_PREFIX}2`, title: "2" },
      { id: `${BOT_COMMAND_IDS.QTY_PREFIX}3`, title: "3" },
    ],
  };
}

export function buildCartSummaryAction(
  cart: BotCart,
  menuItems: BotMenuItem[],
  currency: string,
  language: BotLanguage
): BotOutboundAction {
  const itemMap = new Map(menuItems.map((m) => [m.id, m]));
  const lines: string[] = [t(language, "cart.summaryHeader")];
  let subtotal = 0;

  for (const entry of cart.items) {
    const item = itemMap.get(entry.menuItemId);
    if (!item) continue;
    const lineAmount = item.price * entry.qty;
    subtotal += lineAmount;
    const trans = resolveTranslation(item.translations, language, "Item");
    lines.push(
      t(language, "cart.summaryLine", {
        qty: entry.qty,
        itemName: trans.name,
        lineTotal: formatMoney(lineAmount, currency),
      })
    );
  }

  lines.push("");
  lines.push(
    t(language, "cart.subtotalLine", {
      subtotal: formatMoney(subtotal, currency),
    })
  );
  lines.push(t(language, "cart.summaryFooter"));

  return {
    type: "send_buttons",
    body: lines.join("\n"),
    buttons: [
      {
        id: BOT_COMMAND_IDS.CART_ADD_MORE,
        title: truncateWhatsappText(
          t(language, "cart.btnAddMore"),
          WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS
        ),
      },
      {
        id: BOT_COMMAND_IDS.CART_CONFIRM,
        title: truncateWhatsappText(
          t(language, "cart.btnConfirm"),
          WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS
        ),
      },
      {
        id: BOT_COMMAND_IDS.CART_CANCEL,
        title: truncateWhatsappText(
          t(language, "actions.cancel"),
          WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS
        ),
      },
    ],
  };
}

export function buildCartEditListAction(
  cart: BotCart,
  menuItems: BotMenuItem[],
  currency: string,
  language: BotLanguage
): BotOutboundAction {
  const itemMap = new Map(menuItems.map((m) => [m.id, m]));

  // Reserve 4 rows in options: Clear cart, Back to cart, Cancel, Talk to agent
  const maxItemsInList = WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL - 4;
  const itemRows: ListRowOption[] = [];

  for (const entry of cart.items.slice(0, maxItemsInList)) {
    const item = itemMap.get(entry.menuItemId);
    if (!item) continue;
    const trans = resolveTranslation(item.translations, language, "Item");
    itemRows.push({
      id: `${BOT_COMMAND_IDS.CART_REMOVE_PREFIX}${item.id}`,
      title: truncateWhatsappText(trans.name, WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS),
      description: truncateWhatsappText(
        t(language, "cart.removeRowDesc", {
          qty: entry.qty,
          lineTotal: formatMoney(item.price * entry.qty, currency),
        }),
        WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
      ),
    });
  }

  return {
    type: "send_list",
    body: t(language, "cart.editBody"),
    buttonText: t(language, "cart.editButton"),
    sections: [
      {
        title: truncateWhatsappText(
          t(language, "cart.itemsSection"),
          WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
        ),
        rows: itemRows,
      },
      {
        title: truncateWhatsappText(
          t(language, "menu.optionsSection"),
          WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
        ),
        rows: [
          {
            id: BOT_COMMAND_IDS.CART_CLEAR,
            title: truncateWhatsappText(
              t(language, "cart.clearRow"),
              WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
            ),
            description: truncateWhatsappText(
              t(language, "cart.clearRowDesc"),
              WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
            ),
          },
          {
            id: BOT_COMMAND_IDS.CART_SUMMARY,
            title: truncateWhatsappText(
              t(language, "cart.backRow"),
              WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
            ),
            description: truncateWhatsappText(
              t(language, "cart.backRowDesc"),
              WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS
            ),
          },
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
          },
        ],
      },
    ],
  };
}

export function buildAmbiguousCandidatesAction(
  query: string,
  candidates: BotMenuItem[],
  currency: string,
  language: BotLanguage
): BotOutboundAction {
  const maxCandidates = WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL - 3; // Reserve All categories, Cancel, Talk to agent
  const candidateRows: ListRowOption[] = candidates.slice(0, maxCandidates).map((item) => {
    const trans = resolveTranslation(item.translations, language, "Item");
    const price = formatMoney(item.price, currency);
    const desc = trans.description ? `${price} - ${trans.description}` : price;

    return {
      id: `${BOT_COMMAND_IDS.CAND_PREFIX}${item.id}`,
      title: truncateWhatsappText(trans.name, WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS),
      description: truncateWhatsappText(desc, WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS),
    };
  });

  return {
    type: "send_list",
    body: t(language, "order.candidatesBody", { query }),
    buttonText: t(language, "order.candidatesButton"),
    sections: [
      {
        title: truncateWhatsappText(
          t(language, "order.candidatesSection"),
          WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
        ),
        rows: candidateRows,
      },
      {
        title: truncateWhatsappText(
          t(language, "menu.optionsSection"),
          WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
        ),
        rows: [
          {
            id: BOT_COMMAND_IDS.CMD_CATEGORIES,
            title: truncateWhatsappText(
              t(language, "actions.backToCategories"),
              WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
            ),
          },
          {
            id: BOT_COMMAND_IDS.CMD_CANCEL,
            title: truncateWhatsappText(
              t(language, "actions.cancel"),
              WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
            ),
          },
          {
            id: BOT_COMMAND_IDS.CMD_AGENT,
            title: truncateWhatsappText(
              t(language, "actions.talkToAgent"),
              WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
            ),
          },
        ],
      },
    ],
  };
}
