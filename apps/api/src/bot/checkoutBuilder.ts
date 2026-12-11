import { formatMoney } from "@app/shared";
import { WHATSAPP_LIMITS } from "../whatsapp/constants";
import { truncateWhatsappText } from "../whatsapp/metaClient";
import { calculateCartSubtotal } from "./cartBuilder";
import { BotLanguage, getHotelBotOverrideText, t } from "./i18n";
import { BOT_COMMAND_IDS, resolveTranslation } from "./menuBuilder";
import type {
  BotCart,
  BotHotelSettings,
  BotMenuItem,
  BotOutboundAction,
  ConversationContext,
} from "./types";

function btnTitle(text: string): string {
  return truncateWhatsappText(text, WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS);
}

export function computeCheckoutTotals(
  cart: BotCart,
  menuItems: BotMenuItem[],
  hotel: BotHotelSettings,
  orderType: "delivery" | "dine_in"
): { subtotal: number; deliveryFee: number; total: number } {
  const subtotal = calculateCartSubtotal(cart, menuItems);
  const deliveryFee = orderType === "delivery" ? (hotel.delivery_fee ?? 0) : 0;
  return {
    subtotal,
    deliveryFee,
    total: subtotal + deliveryFee,
  };
}

export function buildDeliveryExtraInfo(
  hotel: BotHotelSettings,
  total: number,
  deliveryFee: number,
  language: BotLanguage
): string {
  const lines: string[] = [];
  if (hotel.delivery_area && hotel.delivery_area.trim().length > 0) {
    lines.push(
      t(language, "order.deliveryAreaLine", {
        deliveryArea: hotel.delivery_area.trim(),
      })
    );
  }
  lines.push(
    t(language, "order.deliveryFeeLine", {
      deliveryFee: formatMoney(deliveryFee, hotel.currency),
    })
  );
  lines.push(
    t(language, "order.totalLine", {
      total: formatMoney(total, hotel.currency),
    })
  );
  return lines.join("\n");
}

export function buildOrderTypePromptAction(language: BotLanguage): BotOutboundAction {
  return {
    type: "send_buttons",
    body: t(language, "order.chooseType"),
    buttons: [
      {
        id: BOT_COMMAND_IDS.ORDER_TYPE_DELIVERY,
        title: btnTitle(t(language, "order.btnDelivery")),
      },
      {
        id: BOT_COMMAND_IDS.ORDER_TYPE_DINE_IN,
        title: btnTitle(t(language, "order.btnDineIn")),
      },
      {
        id: BOT_COMMAND_IDS.CMD_CANCEL,
        title: btnTitle(t(language, "actions.cancel")),
      },
    ],
  };
}

export function buildReuseAddressPromptAction(
  savedAddress: string,
  hotel: BotHotelSettings,
  subtotal: number,
  language: BotLanguage
): BotOutboundAction {
  const deliveryFee = hotel.delivery_fee ?? 0;
  const total = subtotal + deliveryFee;
  const extraInfo = buildDeliveryExtraInfo(hotel, total, deliveryFee, language);

  return {
    type: "send_buttons",
    body: t(language, "address.reusePrompt", {
      savedAddress,
      extraInfo,
    }),
    buttons: [
      {
        id: BOT_COMMAND_IDS.ADDR_REUSE,
        title: btnTitle(t(language, "address.btnReuse")),
      },
      {
        id: BOT_COMMAND_IDS.ADDR_NEW,
        title: btnTitle(t(language, "address.btnNew")),
      },
      {
        id: BOT_COMMAND_IDS.CMD_CANCEL,
        title: btnTitle(t(language, "actions.cancel")),
      },
    ],
  };
}

export function buildAskDeliveryAddressAction(
  hotel: BotHotelSettings,
  subtotal: number,
  language: BotLanguage
): BotOutboundAction {
  const deliveryFee = hotel.delivery_fee ?? 0;
  const total = subtotal + deliveryFee;
  const extraInfo = buildDeliveryExtraInfo(hotel, total, deliveryFee, language);

  return {
    type: "send_text",
    body: t(language, "address.askDelivery", { extraInfo }),
  };
}

export function buildAskDineInTableAction(
  subtotal: number,
  currency: string,
  language: BotLanguage
): BotOutboundAction {
  return {
    type: "send_buttons",
    body: t(language, "address.askDineInTable", {
      total: formatMoney(subtotal, currency),
    }),
    buttons: [
      {
        id: BOT_COMMAND_IDS.ADDR_SKIP,
        title: btnTitle(t(language, "address.btnSkip")),
      },
      {
        id: BOT_COMMAND_IDS.CMD_CANCEL,
        title: btnTitle(t(language, "actions.cancel")),
      },
    ],
  };
}

export function buildPaymentMethodPromptAction(
  cart: BotCart,
  menuItems: BotMenuItem[],
  hotel: BotHotelSettings,
  orderType: "delivery" | "dine_in",
  language: BotLanguage
): BotOutboundAction {
  const { subtotal, deliveryFee, total } = computeCheckoutTotals(
    cart,
    menuItems,
    hotel,
    orderType
  );

  const summaryLines: string[] = [
    t(language, "cart.subtotalLine", { subtotal: formatMoney(subtotal, hotel.currency) }),
  ];
  if (orderType === "delivery") {
    summaryLines.push(
      t(language, "order.deliveryFeeLine", {
        deliveryFee: formatMoney(deliveryFee, hotel.currency),
      })
    );
  }
  summaryLines.push(
    t(language, "order.totalLine", { total: formatMoney(total, hotel.currency) })
  );

  return {
    type: "send_buttons",
    body: t(language, "payment.chooseMethod", {
      totalsSummary: summaryLines.join("\n"),
    }),
    buttons: [
      {
        id: BOT_COMMAND_IDS.PAY_COD,
        title: btnTitle(t(language, "payment.btnCod")),
      },
      {
        id: BOT_COMMAND_IDS.PAY_ONLINE,
        title: btnTitle(t(language, "payment.btnOnline")),
      },
      {
        id: BOT_COMMAND_IDS.CMD_CANCEL,
        title: btnTitle(t(language, "actions.cancel")),
      },
    ],
  };
}

export function buildCodConfirmSummaryAction(
  cart: BotCart,
  menuItems: BotMenuItem[],
  hotel: BotHotelSettings,
  context: ConversationContext,
  language: BotLanguage
): BotOutboundAction {
  const orderType = context.orderType ?? "delivery";
  const { subtotal, deliveryFee, total } = computeCheckoutTotals(
    cart,
    menuItems,
    hotel,
    orderType
  );
  const itemMap = new Map(menuItems.map((m) => [m.id, m]));

  const lines: string[] = [t(language, "payment.codSummaryHeader")];
  for (const entry of cart.items) {
    const item = itemMap.get(entry.menuItemId);
    if (!item) continue;
    const trans = resolveTranslation(item.translations, language, "Item");
    lines.push(
      t(language, "cart.summaryLine", {
        qty: entry.qty,
        itemName: trans.name,
        lineTotal: formatMoney(item.price * entry.qty, hotel.currency),
      })
    );
  }

  lines.push("");
  if (orderType === "delivery") {
    lines.push(
      t(language, "payment.codOrderTypeDelivery", {
        address: context.address ?? "",
      })
    );
    lines.push(
      t(language, "order.deliveryFeeLine", {
        deliveryFee: formatMoney(deliveryFee, hotel.currency),
      })
    );
  } else {
    const tableSuffix = context.tableNote ? ` (${context.tableNote})` : "";
    lines.push(
      t(language, "payment.codOrderTypeDineIn", {
        tableNote: tableSuffix,
      })
    );
  }

  lines.push(
    t(language, "cart.subtotalLine", { subtotal: formatMoney(subtotal, hotel.currency) })
  );
  lines.push(
    t(language, "order.totalLine", { total: formatMoney(total, hotel.currency) })
  );
  lines.push("");
  lines.push(t(language, "payment.codConfirmPrompt"));

  return {
    type: "send_buttons",
    body: lines.join("\n"),
    buttons: [
      {
        id: BOT_COMMAND_IDS.COD_CONFIRM,
        title: btnTitle(t(language, "payment.btnFinalConfirm")),
      },
      {
        id: BOT_COMMAND_IDS.CMD_CANCEL,
        title: btnTitle(t(language, "actions.cancel")),
      },
    ],
  };
}

export function buildOnlineInstructionsAction(
  hotel: BotHotelSettings,
  total: number,
  language: BotLanguage
): BotOutboundAction {
  const paymentMessage = getHotelBotOverrideText(language, "payment", hotel);
  const accountLine = hotel.payment_account
    ? t(language, "payment.accountLine", { account: hotel.payment_account })
    : "";
  const instructionsLine = hotel.payment_instructions
    ? t(language, "payment.instructionsLine", { instructions: hotel.payment_instructions })
    : "";

  return {
    type: "send_text",
    body: t(language, "payment.onlineInstructions", {
      paymentMessage,
      accountLine,
      instructionsLine,
      total: formatMoney(total, hotel.currency),
    }),
  };
}
