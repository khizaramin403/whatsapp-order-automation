import { formatMoney } from "@app/shared";
import {
  buildAmbiguousCandidatesAction,
  buildCartEditListAction,
  buildCartSummaryAction,
  buildQuantityPromptAction,
  calculateCartSubtotal,
  parseCart,
  removeItemFromCart,
  tryAddEntriesToCart,
} from "./cartBuilder";
import {
  buildAskDeliveryAddressAction,
  buildAskDineInTableAction,
  buildCodConfirmSummaryAction,
  buildOnlineInstructionsAction,
  buildOrderTypePromptAction,
  buildPaymentMethodPromptAction,
  buildReuseAddressPromptAction,
  computeCheckoutTotals,
} from "./checkoutBuilder";
import {
  ALLOWED_PROOF_MIME_TYPES,
  BOT_LIMITS,
  normalizeProofMimeType,
} from "./constants";
import {
  BotLanguage,
  getHotelBotOverrideText,
  normalizeBotLanguage,
  t,
} from "./i18n";
import {
  BOT_COMMAND_IDS,
  buildCategoriesListAction,
  buildCategoryItemsActions,
  resolveTranslation,
} from "./menuBuilder";
import { detectBotCommand, normalizeBotInput } from "./normalize";
import { buildClosedHotelMessage, evaluateOpeningHours } from "./openingHours";
import {
  parseCartCommand,
  parseFreeTextOrder,
  parseQuantityInput,
} from "./orderParser";
import {
  BOT_STATES,
  BotMenuItem,
  BotOutboundAction,
  BotState,
  BotStepResult,
  BotTurnInput,
  ConversationContext,
} from "./types";

const SUPPORTED_INBOUND_TYPES = new Set([
  "text",
  "interactive",
  "image",
  "location",
  "document",
]);

function parseContext(raw: unknown): ConversationContext {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  return { ...(raw as ConversationContext) };
}

function asValidBotState(rawState: string | undefined | null): BotState | null {
  if (!rawState) return null;
  return (BOT_STATES as readonly string[]).includes(rawState) ? (rawState as BotState) : null;
}

function buildLanguagePromptAction(
  hotelName: string,
  currentLanguage: BotLanguage
): BotOutboundAction {
  return {
    type: "send_buttons",
    body: t(currentLanguage, "language.prompt", { hotelName }),
    buttons: [
      { id: BOT_COMMAND_IDS.LANG_EN, title: "English" },
      { id: BOT_COMMAND_IDS.LANG_UR, title: "Roman Urdu" },
      { id: BOT_COMMAND_IDS.LANG_AR, title: "العربية" },
    ],
  };
}

function parseLanguageChoice(
  interactiveId: string | undefined,
  text: string | null | undefined
): BotLanguage | null {
  if (interactiveId === BOT_COMMAND_IDS.LANG_EN) return "en";
  if (interactiveId === BOT_COMMAND_IDS.LANG_UR) return "ur-Latn";
  if (interactiveId === BOT_COMMAND_IDS.LANG_AR) return "ar";

  const normalized = normalizeBotInput(text);
  if (!normalized) return null;

  if (normalized === "1" || normalized === "en" || normalized === "english") {
    return "en";
  }
  if (
    normalized === "2" ||
    normalized === "ur" ||
    normalized === "urdu" ||
    normalized === "roman urdu" ||
    normalized === "ur latn"
  ) {
    return "ur-Latn";
  }
  if (
    normalized === "3" ||
    normalized === "ar" ||
    normalized === "arabic" ||
    normalized === "عربي" ||
    normalized === "عربيه" ||
    normalized === "العربيه"
  ) {
    return "ar";
  }

  return null;
}

function parseOrderTypeText(text: string | null | undefined): "delivery" | "dine_in" | null {
  const norm = normalizeBotInput(text);
  if (!norm) return null;
  if (
    norm === "delivery" ||
    norm === "home delivery" ||
    norm === "deliver" ||
    norm === "توصيل" ||
    norm === "دليفري"
  ) {
    return "delivery";
  }
  if (
    norm === "dine in" ||
    norm === "dinein" ||
    norm === "dine" ||
    norm === "table" ||
    norm === "داخل المطعم" ||
    norm === "محلي" ||
    norm === "مطعم"
  ) {
    return "dine_in";
  }
  return null;
}

function parsePaymentMethodText(text: string | null | undefined): "cod" | "online" | null {
  const norm = normalizeBotInput(text);
  if (!norm) return null;
  if (
    norm === "cod" ||
    norm === "cash" ||
    norm === "cash on delivery" ||
    norm === "الدفع عند الاستلام" ||
    norm === "كاش" ||
    norm === "نقد" ||
    norm === "نقدا"
  ) {
    return "cod";
  }
  if (
    norm === "online" ||
    norm === "online payment" ||
    norm === "bank" ||
    norm === "transfer" ||
    norm === "دفع الكتروني" ||
    norm === "تحويل" ||
    norm === "اونلاين"
  ) {
    return "online";
  }
  return null;
}

function isFinalConfirmText(text: string | null | undefined): boolean {
  const norm = normalizeBotInput(text);
  return new Set([
    "confirm",
    "place order",
    "yes",
    "ok",
    "haan",
    "ji",
    "order bhejen",
    "نعم",
    "تاكيد",
    "تاكيد الطلب",
    "موافق",
  ]).has(norm);
}

function isSkipText(text: string | null | undefined): boolean {
  const norm = normalizeBotInput(text);
  return new Set(["skip", "skip karen", "تخطي", "لا", "none"]).has(norm);
}

function formatLocationAddress(location: NonNullable<BotTurnInput["inbound"]["location"]>): string {
  const coords = `(${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)})`;
  const parts = [location.name, location.address]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v && v.length > 0));
  return parts.length > 0 ? `${parts.join(", ")} ${coords}` : `Location pin ${coords}`;
}

function buildDineInNote(tableNote: string | null | undefined): string | null {
  return tableNote && tableNote.trim().length > 0
    ? `Dine-in table: ${tableNote.trim()}`
    : null;
}

function repeatLastQuestionActions(
  state: BotState,
  context: ConversationContext,
  input: BotTurnInput,
  language: BotLanguage
): BotOutboundAction[] {
  if (state === "LANGUAGE") {
    return [buildLanguagePromptAction(input.hotel.name, language)];
  }

  const cart = parseCart(input.conversation?.cart_json);

  if (state === "ORDER_TYPE") {
    return [buildOrderTypePromptAction(language)];
  }

  if (state === "ADDRESS") {
    const subtotal = calculateCartSubtotal(cart, input.menu.items);
    if (context.orderType === "dine_in") {
      return [buildAskDineInTableAction(subtotal, input.hotel.currency, language)];
    }
    if (context.addressView === "reuse_prompt" && input.customer.last_address) {
      return [
        buildReuseAddressPromptAction(
          input.customer.last_address,
          input.hotel,
          subtotal,
          language
        ),
      ];
    }
    return [buildAskDeliveryAddressAction(input.hotel, subtotal, language)];
  }

  if (state === "PAYMENT_METHOD") {
    if (context.paymentView === "cod_confirm") {
      return [
        buildCodConfirmSummaryAction(cart, input.menu.items, input.hotel, context, language),
      ];
    }
    return [
      buildPaymentMethodPromptAction(
        cart,
        input.menu.items,
        input.hotel,
        context.orderType ?? "delivery",
        language
      ),
    ];
  }

  if (state === "AWAITING_SCREENSHOT") {
    return [{ type: "send_text", body: t(language, "payment.awaitingScreenshotReminder") }];
  }

  if (state === "CONFIRMED") {
    return [
      {
        type: "send_text",
        body: t(language, "order.confirmedHelp", {
          orderNumber: context.lastOrderNumber ?? "",
        }),
      },
    ];
  }

  if (state === "CART") {
    if (context.cartView === "awaiting_qty" && context.pendingItemId) {
      const pendingItem = input.menu.items.find(
        (m) => m.id === context.pendingItemId && m.is_available
      );
      if (pendingItem) {
        return [buildQuantityPromptAction(pendingItem, input.hotel.currency, language)];
      }
    }

    if (context.cartView === "edit" && cart.items.length > 0) {
      return [buildCartEditListAction(cart, input.menu.items, input.hotel.currency, language)];
    }

    if (context.cartView === "ambiguous" && context.ambiguousCandidateIds?.length) {
      const idSet = new Set(context.ambiguousCandidateIds);
      const candidates = input.menu.items.filter((m) => idSet.has(m.id) && m.is_available);
      if (candidates.length > 0) {
        return [
          buildAmbiguousCandidatesAction(
            context.ambiguousQuery ?? "",
            candidates,
            input.hotel.currency,
            language
          ),
        ];
      }
    }

    if (cart.items.length > 0) {
      return [buildCartSummaryAction(cart, input.menu.items, input.hotel.currency, language)];
    }
  }

  if (context.menuView === "items" && context.selectedCategoryId) {
    return buildCategoryItemsActions({
      categories: input.menu.categories,
      items: input.menu.items,
      categoryId: context.selectedCategoryId,
      currency: input.hotel.currency,
      language,
      offset: context.itemPageOffset ?? 0,
    });
  }

  return [
    buildCategoriesListAction(
      input.menu.categories,
      language,
      context.categoryPageOffset ?? 0
    ),
  ];
}

function handleAddItemWithQty(params: {
  input: BotTurnInput;
  context: ConversationContext;
  activeLanguage: BotLanguage;
  entries: Array<{ item: BotMenuItem; qty: number }>;
}): BotStepResult {
  const { input, context, activeLanguage, entries } = params;
  const cart = parseCart(input.conversation?.cart_json);
  const addResult = tryAddEntriesToCart(cart, entries, BOT_LIMITS.MAX_QTY_PER_ITEM);

  if (!addResult.ok) {
    const trans = resolveTranslation(addResult.item.translations, activeLanguage, "Item");
    const maxMsg = t(activeLanguage, "cart.maxQtyExceeded", {
      maxQty: BOT_LIMITS.MAX_QTY_PER_ITEM,
      currentQty: addResult.currentQty,
      itemName: trans.name,
    });

    if (cart.items.length > 0) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "CART",
        nextContext: {
          ...context,
          languageSelected: true,
          cartView: "summary",
          pendingItemId: undefined,
          pendingQty: undefined,
          ambiguousCandidateIds: undefined,
          ambiguousQuery: undefined,
        },
        nextCart: cart,
        outboundActions: [
          { type: "send_text", body: maxMsg },
          buildCartSummaryAction(cart, input.menu.items, input.hotel.currency, activeLanguage),
        ],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "MENU",
      nextContext: {
        ...context,
        languageSelected: true,
        menuView: "categories",
        cartView: undefined,
        pendingItemId: undefined,
        pendingQty: undefined,
      },
      nextCart: null,
      outboundActions: [
        { type: "send_text", body: maxMsg },
        buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
      ],
    };
  }

  return {
    markReadWaMessageId: input.inbound.waMessageId,
    nextState: "CART",
    nextContext: {
      languageSelected: true,
      cartView: "summary",
      pendingItemId: undefined,
      pendingQty: undefined,
      ambiguousCandidateIds: undefined,
      ambiguousQuery: undefined,
    },
    nextCart: addResult.cart,
    outboundActions: [
      buildCartSummaryAction(
        addResult.cart,
        input.menu.items,
        input.hotel.currency,
        activeLanguage
      ),
    ],
  };
}

function handleFreeTextOrderTurn(params: {
  input: BotTurnInput;
  currentState: BotState;
  context: ConversationContext;
  activeLanguage: BotLanguage;
  textBody: string;
}): BotStepResult {
  const { input, currentState, context, activeLanguage, textBody } = params;
  const cart = parseCart(input.conversation?.cart_json);
  const outcome = parseFreeTextOrder(textBody, input.menu.items);

  if (outcome.kind === "matched") {
    return handleAddItemWithQty({
      input,
      context,
      activeLanguage,
      entries: outcome.entries,
    });
  }

  if (outcome.kind === "ambiguous") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: currentState === "CART" ? "CART" : "MENU",
      nextContext: {
        ...context,
        languageSelected: true,
        cartView: "ambiguous",
        pendingQty: outcome.explicitQty ? outcome.qty : null,
        ambiguousCandidateIds: outcome.candidates.map((c) => c.id),
        ambiguousQuery: outcome.query,
      },
      nextCart: cart.items.length > 0 ? cart : null,
      outboundActions: [
        buildAmbiguousCandidatesAction(
          outcome.query,
          outcome.candidates,
          input.hotel.currency,
          activeLanguage
        ),
      ],
    };
  }

  if (outcome.kind === "unavailable") {
    const trans = resolveTranslation(outcome.item.translations, activeLanguage, "Item");
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: currentState,
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [
        {
          type: "send_text",
          body: t(activeLanguage, "order.itemUnavailable", { itemName: trans.name }),
        },
        ...repeatLastQuestionActions(currentState, context, input, activeLanguage),
      ],
    };
  }

  if (outcome.kind === "invalid_qty") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: currentState,
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [
        {
          type: "send_text",
          body: t(activeLanguage, "cart.invalidQty", { maxQty: BOT_LIMITS.MAX_QTY_PER_ITEM }),
        },
        ...repeatLastQuestionActions(currentState, context, input, activeLanguage),
      ],
    };
  }

  if (currentState === "MENU" && context.menuView !== "items") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "MENU",
      nextContext: {
        ...context,
        languageSelected: true,
        menuView: "categories",
      },
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [
        {
          type: "send_text",
          body: t(activeLanguage, "order.noMatch", { query: textBody.trim() }),
        },
        buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
      ],
    };
  }

  return {
    markReadWaMessageId: input.inbound.waMessageId,
    nextState: currentState,
    nextContext: context,
    nextCart: input.conversation?.cart_json ?? null,
    outboundActions: [
      { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
      ...repeatLastQuestionActions(currentState, context, input, activeLanguage),
    ],
  };
}

function proceedFromCartConfirm(input: BotTurnInput, activeLanguage: BotLanguage): BotStepResult {
  const cart = parseCart(input.conversation?.cart_json);
  if (cart.items.length === 0) {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "MENU",
      nextContext: { languageSelected: true, menuView: "categories" },
      nextCart: null,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "cart.empty") },
        buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
      ],
    };
  }

  const subtotal = calculateCartSubtotal(cart, input.menu.items);
  const minimumOrder = input.hotel.minimum_order ?? 0;

  if (minimumOrder > 0 && subtotal < minimumOrder) {
    const remaining = minimumOrder - subtotal;
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "CART",
      nextContext: { languageSelected: true, cartView: "summary" },
      nextCart: cart,
      outboundActions: [
        {
          type: "send_text",
          body: t(activeLanguage, "cart.minimumNotReached", {
            minimumOrder: formatMoney(minimumOrder, input.hotel.currency),
            subtotal: formatMoney(subtotal, input.hotel.currency),
            remaining: formatMoney(remaining, input.hotel.currency),
          }),
        },
        buildCartSummaryAction(cart, input.menu.items, input.hotel.currency, activeLanguage),
      ],
    };
  }

  return {
    markReadWaMessageId: input.inbound.waMessageId,
    nextState: "ORDER_TYPE",
    nextContext: { languageSelected: true },
    nextCart: cart,
    outboundActions: [buildOrderTypePromptAction(activeLanguage)],
  };
}

const IDLE_IN_PROGRESS_STATES = new Set<BotState>([
  "CART",
  "ORDER_TYPE",
  "ADDRESS",
  "PAYMENT_METHOD",
  "AWAITING_SCREENSHOT",
]);

function hasInProgressOrderState(
  state: BotState | null,
  context: ConversationContext,
  cartJson: unknown
): boolean {
  if (!state || state === "CONFIRMED" || state === "HUMAN") {
    return false;
  }
  if (IDLE_IN_PROGRESS_STATES.has(state)) {
    return true;
  }
  if (state === "MENU") {
    const cart = parseCart(cartJson);
    return cart.items.length > 0 || context.menuView === "items" || Boolean(context.pendingItemId);
  }
  return false;
}

/**
 * Pure, stateless WhatsApp bot state machine for Steps 4.3, 4.4, 4.5 & 4.6:
 * - Language selection & switching
 * - Multilingual menu categories, pagination, and free-text order parsing
 * - Cart summary, quantities, and editing
 * - Checkout: ORDER_TYPE, ADDRESS, minimum order & delivery fee checks, PAYMENT_METHOD, AWAITING_SCREENSHOT
 * - Opening hours check, HUMAN takeover & expiry, and idle session reset
 */
export function processBotTurn(input: BotTurnInput): BotStepResult {
  const result = executeBotTurn(input);
  const now = input.now ?? new Date();
  const humanUntil = input.conversation?.human_until ?? null;
  const humanExpired =
    input.conversation?.state === "HUMAN" &&
    humanUntil !== null &&
    humanUntil.getTime() <= now.getTime();

  if (humanExpired && result.setHumanUntil === undefined) {
    return { ...result, setHumanUntil: null };
  }
  return result;
}

function executeBotTurn(input: BotTurnInput): BotStepResult {
  const now = input.now ?? new Date();
  const rawContext = parseContext(input.conversation?.context_json);
  const rawState = asValidBotState(input.conversation?.state);
  const customerHasLanguage =
    Boolean(input.customer.language && input.customer.language.trim().length > 0) &&
    (Boolean(input.conversation) || rawContext.languageSelected === true);

  const activeLanguage = normalizeBotLanguage(
    input.customer.language || input.hotel.default_language
  );

  // Ignore unsupported message types (stickers, reactions, audio, video, etc.) without crashing
  if (!SUPPORTED_INBOUND_TYPES.has(input.inbound.type)) {
    return {
      nextState: rawState ?? (customerHasLanguage ? "MENU" : "LANGUAGE"),
      nextContext: rawContext,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [],
    };
  }

  const interactiveId = input.inbound.interactive?.id;
  const textBody = input.inbound.text;
  const globalCommand = detectBotCommand(textBody);
  const hoursStatus = evaluateOpeningHours(input.hotel.open_hours, input.hotel.timezone, now);

  // Human takeover check: stay silent while human_until is in the future (unless customer exits via menu/bot/cancel)
  const humanUntil = input.conversation?.human_until ?? null;
  const isHumanState = rawState === "HUMAN";
  const hasFutureHumanUntil = humanUntil !== null && humanUntil.getTime() > now.getTime();
  const hasExpiredHumanUntil = humanUntil !== null && humanUntil.getTime() <= now.getTime();
  const isHumanTakeoverActive = hasFutureHumanUntil || (isHumanState && humanUntil === null);
  const humanExpired = isHumanState && hasExpiredHumanUntil;

  if (isHumanTakeoverActive) {
    if (interactiveId === BOT_COMMAND_IDS.CMD_CANCEL || globalCommand === "cancel") {
      if (!hoursStatus.isOpen) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: customerHasLanguage ? "MENU" : "LANGUAGE",
          nextContext: { languageSelected: customerHasLanguage },
          nextCart: null,
          setHumanUntil: null,
          outboundActions: [
            {
              type: "send_text",
              body: buildClosedHotelMessage({
                lang: activeLanguage,
                hotelName: input.hotel.name,
                openHours: input.hotel.open_hours,
                status: hoursStatus,
              }),
            },
          ],
        };
      }

      if (!customerHasLanguage) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "LANGUAGE",
          nextContext: { languageSelected: false },
          nextCart: null,
          setHumanUntil: null,
          outboundActions: [
            { type: "send_text", body: t(activeLanguage, "commands.cancelled") },
            buildLanguagePromptAction(input.hotel.name, activeLanguage),
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "MENU",
        nextContext: {
          languageSelected: true,
          menuView: "categories",
          categoryPageOffset: 0,
        },
        nextCart: null,
        setHumanUntil: null,
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "commands.cancelled") },
          buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
        ],
      };
    }

    if (globalCommand === "menu" || globalCommand === "bot") {
      if (!hoursStatus.isOpen) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: customerHasLanguage ? "MENU" : "LANGUAGE",
          nextContext: { languageSelected: customerHasLanguage, menuView: "categories", categoryPageOffset: 0 },
          nextCart: input.conversation?.cart_json ?? null,
          setHumanUntil: null,
          outboundActions: [
            {
              type: "send_text",
              body: buildClosedHotelMessage({
                lang: activeLanguage,
                hotelName: input.hotel.name,
                openHours: input.hotel.open_hours,
                status: hoursStatus,
              }),
            },
          ],
        };
      }

      if (!customerHasLanguage) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "LANGUAGE",
          nextContext: { languageSelected: false },
          nextCart: input.conversation?.cart_json ?? null,
          setHumanUntil: null,
          outboundActions: [buildLanguagePromptAction(input.hotel.name, activeLanguage)],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "MENU",
        nextContext: {
          languageSelected: true,
          menuView: "categories",
          categoryPageOffset: 0,
        },
        nextCart: input.conversation?.cart_json ?? null,
        setHumanUntil: null,
        outboundActions: [buildCategoriesListAction(input.menu.categories, activeLanguage, 0)],
      };
    }

    return {
      nextState: "HUMAN",
      nextContext: rawContext,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [],
    };
  }

  // If human_until has expired, resume at MENU (or LANGUAGE) and clear human_until via processBotTurn wrapper
  const currentState: BotState | null = humanExpired
    ? customerHasLanguage
      ? "MENU"
      : "LANGUAGE"
    : rawState;
  const context: ConversationContext = humanExpired
    ? {
        ...rawContext,
        languageSelected: customerHasLanguage,
        menuView: "categories",
        categoryPageOffset: 0,
      }
    : rawContext;

  // Payment proof re-upload for an existing online order whose payment was marked "not_received"
  if (
    currentState !== "AWAITING_SCREENSHOT" &&
    input.latestNotReceivedOnlineOrder &&
    (input.inbound.type === "image" || input.inbound.type === "document") &&
    input.inbound.media?.id
  ) {
    const mimeHint = normalizeProofMimeType(input.inbound.media.mimeType);
    if (mimeHint && !ALLOWED_PROOF_MIME_TYPES.has(mimeHint)) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: currentState ?? "CONFIRMED",
        nextContext: context,
        nextCart: input.conversation?.cart_json ?? null,
        ...(humanExpired ? { setHumanUntil: null } : {}),
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "payment.invalidProofType") },
        ],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: currentState ?? "CONFIRMED",
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      ...(humanExpired ? { setHumanUntil: null } : {}),
      outboundActions: [],
      sideEffects: [
        {
          type: "reupload_payment_proof",
          orderId: input.latestNotReceivedOnlineOrder.id,
          orderNumber: input.latestNotReceivedOnlineOrder.number,
          mediaId: input.inbound.media.id,
          mimeTypeHint: input.inbound.media.mimeType,
        },
      ],
    };
  }

  // Opening hours gate: when closed, do not advance order steps; reply with hours & next open time
  if (!hoursStatus.isOpen) {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: currentState ?? (customerHasLanguage ? "MENU" : "LANGUAGE"),
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      ...(humanExpired ? { setHumanUntil: null } : {}),
      outboundActions: [
        {
          type: "send_text",
          body: buildClosedHotelMessage({
            lang: activeLanguage,
            hotelName: input.hotel.name,
            openHours: input.hotel.open_hours,
            status: hoursStatus,
          }),
        },
      ],
    };
  }

  // Idle session reset: reset stale in-progress orders after inactivity without touching CONFIRMED carts
  const updatedAt = input.conversation?.updated_at;
  if (
    updatedAt &&
    now.getTime() - updatedAt.getTime() > BOT_LIMITS.IDLE_RESET_MS &&
    hasInProgressOrderState(currentState, context, input.conversation?.cart_json)
  ) {
    if (!customerHasLanguage) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "LANGUAGE",
        nextContext: { languageSelected: false },
        nextCart: null,
        ...(humanExpired ? { setHumanUntil: null } : {}),
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "session.idleReset").trim() },
          buildLanguagePromptAction(input.hotel.name, activeLanguage),
        ],
      };
    }

    const welcomeText = getHotelBotOverrideText(activeLanguage, "welcome", input.hotel);
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "MENU",
      nextContext: {
        languageSelected: true,
        menuView: "categories",
        categoryPageOffset: 0,
      },
      nextCart: null,
      ...(humanExpired ? { setHumanUntil: null } : {}),
      outboundActions: [
        {
          type: "send_text",
          body: `${t(activeLanguage, "session.idleReset")}${welcomeText}`,
        },
        buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
      ],
    };
  }

  // Global command / row: Talk to agent (available in every step)
  if (interactiveId === BOT_COMMAND_IDS.CMD_AGENT || globalCommand === "agent") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "HUMAN",
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      setHumanUntil: new Date(now.getTime() + BOT_LIMITS.HUMAN_HANDOFF_DURATION_MS),
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "commands.agentConnected") },
      ],
    };
  }

  // Post-CONFIRMED "cancel" checks whether the customer's last order is still PENDING
  if (
    currentState === "CONFIRMED" &&
    (interactiveId === BOT_COMMAND_IDS.CMD_CANCEL || globalCommand === "cancel")
  ) {
    if (input.lastOrder && context.lastOrderId === input.lastOrder.id) {
      if (input.lastOrder.status === "PENDING") {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: {
            languageSelected: true,
            menuView: "categories",
            categoryPageOffset: 0,
            lastOrderId: null,
            lastOrderNumber: null,
          },
          nextCart: null,
          sideEffects: [
            {
              type: "cancel_last_order",
              orderId: input.lastOrder.id,
              orderNumber: input.lastOrder.number,
            },
          ],
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "order.cancelledSuccess", {
                orderNumber: input.lastOrder.number,
              }),
            },
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "CONFIRMED",
        nextContext: context,
        nextCart: input.conversation?.cart_json ?? null,
        outboundActions: [
          {
            type: "send_text",
            body: t(activeLanguage, "order.cannotCancelContactHotel", {
              orderNumber: input.lastOrder.number,
              status: input.lastOrder.status,
            }),
          },
        ],
      };
    }
  }

  // Global command / row: Cancel (resets conversation & cart to the start)
  if (
    interactiveId === BOT_COMMAND_IDS.CMD_CANCEL ||
    interactiveId === BOT_COMMAND_IDS.CART_CANCEL ||
    globalCommand === "cancel"
  ) {
    if (!customerHasLanguage) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "LANGUAGE",
        nextContext: { languageSelected: false },
        nextCart: null,
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "commands.cancelled") },
          buildLanguagePromptAction(input.hotel.name, activeLanguage),
        ],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "MENU",
      nextContext: {
        languageSelected: true,
        menuView: "categories",
        categoryPageOffset: 0,
      },
      nextCart: null,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "commands.cancelled") },
        buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
      ],
    };
  }

  // Global command: "language" lets the customer change language at any time
  if (globalCommand === "language") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "LANGUAGE",
      nextContext: {
        ...context,
        menuView: undefined,
        selectedCategoryId: undefined,
        categoryPageOffset: 0,
        itemPageOffset: 0,
        cartView: undefined,
        pendingItemId: undefined,
        pendingQty: undefined,
        ambiguousCandidateIds: undefined,
        ambiguousQuery: undefined,
      },
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [buildLanguagePromptAction(input.hotel.name, activeLanguage)],
    };
  }

  // First message of a new customer or customer without a language
  if (!customerHasLanguage && currentState !== "LANGUAGE") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "LANGUAGE",
      nextContext: { languageSelected: false },
      nextCart: null,
      outboundActions: [buildLanguagePromptAction(input.hotel.name, activeLanguage)],
    };
  }

  // State: LANGUAGE
  if (currentState === "LANGUAGE" || !customerHasLanguage) {
    const chosenLanguage = parseLanguageChoice(interactiveId, textBody);
    if (chosenLanguage) {
      const welcomeText = getHotelBotOverrideText(chosenLanguage, "welcome", input.hotel);
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "MENU",
        nextContext: {
          languageSelected: true,
          menuView: "categories",
          categoryPageOffset: 0,
          itemPageOffset: 0,
        },
        nextCart: input.conversation?.cart_json ?? null,
        updateCustomerLanguage: chosenLanguage,
        outboundActions: [
          { type: "send_text", body: welcomeText },
          buildCategoriesListAction(input.menu.categories, chosenLanguage, 0),
        ],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "LANGUAGE",
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
        buildLanguagePromptAction(input.hotel.name, activeLanguage),
      ],
    };
  }

  // Global command: "menu" / "Add more" / "All categories" shows the menu again
  if (
    globalCommand === "menu" ||
    interactiveId === BOT_COMMAND_IDS.CMD_CATEGORIES ||
    interactiveId === BOT_COMMAND_IDS.CART_ADD_MORE
  ) {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "MENU",
      nextContext: {
        languageSelected: true,
        menuView: "categories",
        categoryPageOffset: 0,
        itemPageOffset: 0,
      },
      nextCart: currentState === "CONFIRMED" ? null : (input.conversation?.cart_json ?? null),
      outboundActions: [buildCategoriesListAction(input.menu.categories, activeLanguage, 0)],
    };
  }

  // Candidate selection from an ambiguous free-text order list
  if (interactiveId?.startsWith(BOT_COMMAND_IDS.CAND_PREFIX)) {
    const itemId = interactiveId.slice(BOT_COMMAND_IDS.CAND_PREFIX.length);
    const chosenItem = input.menu.items.find((m) => m.id === itemId);

    if (!chosenItem || !chosenItem.is_available) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "MENU",
        nextContext: {
          languageSelected: true,
          menuView: "categories",
          categoryPageOffset: 0,
        },
        nextCart: input.conversation?.cart_json ?? null,
        outboundActions: [
          {
            type: "send_text",
            body: t(activeLanguage, "order.itemUnavailable", {
              itemName: chosenItem
                ? resolveTranslation(chosenItem.translations, activeLanguage, "Item").name
                : "Item",
            }),
          },
          buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
        ],
      };
    }

    if (
      typeof context.pendingQty === "number" &&
      context.pendingQty >= 1 &&
      context.pendingQty <= BOT_LIMITS.MAX_QTY_PER_ITEM
    ) {
      return handleAddItemWithQty({
        input,
        context,
        activeLanguage,
        entries: [{ item: chosenItem, qty: context.pendingQty }],
      });
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "CART",
      nextContext: {
        languageSelected: true,
        cartView: "awaiting_qty",
        pendingItemId: chosenItem.id,
        pendingQty: undefined,
        ambiguousCandidateIds: undefined,
        ambiguousQuery: undefined,
      },
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [
        buildQuantityPromptAction(chosenItem, input.hotel.currency, activeLanguage),
      ],
    };
  }

  // State: MENU
  if (currentState === "MENU" || currentState === null) {
    if (interactiveId?.startsWith(BOT_COMMAND_IDS.PAGE_CAT_PREFIX)) {
      const offsetRaw = Number(interactiveId.slice(BOT_COMMAND_IDS.PAGE_CAT_PREFIX.length));
      const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "MENU",
        nextContext: {
          ...context,
          languageSelected: true,
          menuView: "categories",
          selectedCategoryId: undefined,
          categoryPageOffset: offset,
        },
        nextCart: input.conversation?.cart_json ?? null,
        outboundActions: [
          buildCategoriesListAction(input.menu.categories, activeLanguage, offset),
        ],
      };
    }

    if (interactiveId?.startsWith(BOT_COMMAND_IDS.CAT_PREFIX)) {
      const categoryId = interactiveId.slice(BOT_COMMAND_IDS.CAT_PREFIX.length);
      const exists = input.menu.categories.some((c) => c.id === categoryId);
      if (exists) {
        const actions = buildCategoryItemsActions({
          categories: input.menu.categories,
          items: input.menu.items,
          categoryId,
          currency: input.hotel.currency,
          language: activeLanguage,
          offset: 0,
        });

        const hasAvailableItems = input.menu.items.some(
          (item) => item.category_id === categoryId && item.is_available
        );

        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: {
            ...context,
            languageSelected: true,
            menuView: hasAvailableItems ? "items" : "categories",
            selectedCategoryId: hasAvailableItems ? categoryId : undefined,
            itemPageOffset: 0,
          },
          nextCart: input.conversation?.cart_json ?? null,
          outboundActions: actions,
        };
      }
    }

    if (interactiveId?.startsWith(BOT_COMMAND_IDS.PAGE_ITEM_PREFIX)) {
      const rest = interactiveId.slice(BOT_COMMAND_IDS.PAGE_ITEM_PREFIX.length);
      const [categoryId, offsetStr] = rest.split(":");
      const offsetRaw = Number(offsetStr);
      const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

      if (categoryId && input.menu.categories.some((c) => c.id === categoryId)) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: {
            ...context,
            languageSelected: true,
            menuView: "items",
            selectedCategoryId: categoryId,
            itemPageOffset: offset,
          },
          nextCart: input.conversation?.cart_json ?? null,
          outboundActions: buildCategoryItemsActions({
            categories: input.menu.categories,
            items: input.menu.items,
            categoryId,
            currency: input.hotel.currency,
            language: activeLanguage,
            offset,
          }),
        };
      }
    }

    if (interactiveId?.startsWith(BOT_COMMAND_IDS.ITEM_PREFIX)) {
      const itemId = interactiveId.slice(BOT_COMMAND_IDS.ITEM_PREFIX.length);
      const item = input.menu.items.find((m) => m.id === itemId);

      if (!item || !item.is_available) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: {
            ...context,
            languageSelected: true,
            menuView: "categories",
            selectedCategoryId: undefined,
          },
          nextCart: input.conversation?.cart_json ?? null,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "order.itemUnavailable", {
                itemName: item
                  ? resolveTranslation(item.translations, activeLanguage, "Item").name
                  : "Item",
              }),
            },
            buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "CART",
        nextContext: {
          languageSelected: true,
          cartView: "awaiting_qty",
          pendingItemId: item.id,
          pendingQty: undefined,
        },
        nextCart: input.conversation?.cart_json ?? null,
        outboundActions: [buildQuantityPromptAction(item, input.hotel.currency, activeLanguage)],
      };
    }

    if (textBody && textBody.trim().length > 0) {
      const cart = parseCart(input.conversation?.cart_json);
      const cartCmd = parseCartCommand(textBody, cart.items, input.menu.items);
      if (cartCmd?.kind === "clear") {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: { languageSelected: true, menuView: "categories" },
          nextCart: null,
          outboundActions: [
            { type: "send_text", body: t(activeLanguage, "cart.cleared") },
            buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
          ],
        };
      }

      return handleFreeTextOrderTurn({
        input,
        currentState: "MENU",
        context,
        activeLanguage,
        textBody,
      });
    }
  }

  // State: CART
  if (currentState === "CART") {
    const cart = parseCart(input.conversation?.cart_json);

    if (context.cartView === "awaiting_qty" && context.pendingItemId) {
      const pendingItem = input.menu.items.find((m) => m.id === context.pendingItemId);
      if (!pendingItem || !pendingItem.is_available) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: { languageSelected: true, menuView: "categories" },
          nextCart: cart.items.length > 0 ? cart : null,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "order.itemUnavailable", {
                itemName: pendingItem
                  ? resolveTranslation(pendingItem.translations, activeLanguage, "Item").name
                  : "Item",
              }),
            },
            buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
          ],
        };
      }

      let chosenQty: number | null = null;
      if (interactiveId?.startsWith(BOT_COMMAND_IDS.QTY_PREFIX)) {
        const parsedBtnQty = Number(interactiveId.slice(BOT_COMMAND_IDS.QTY_PREFIX.length));
        if (
          Number.isInteger(parsedBtnQty) &&
          parsedBtnQty >= 1 &&
          parsedBtnQty <= BOT_LIMITS.MAX_QTY_PER_ITEM
        ) {
          chosenQty = parsedBtnQty;
        }
      } else if (textBody) {
        const qtyRes = parseQuantityInput(textBody);
        if (qtyRes.status === "valid") {
          chosenQty = qtyRes.qty;
        } else {
          return {
            markReadWaMessageId: input.inbound.waMessageId,
            nextState: "CART",
            nextContext: context,
            nextCart: input.conversation?.cart_json ?? null,
            outboundActions: [
              {
                type: "send_text",
                body: t(activeLanguage, "cart.invalidQty", {
                  maxQty: BOT_LIMITS.MAX_QTY_PER_ITEM,
                }),
              },
              buildQuantityPromptAction(pendingItem, input.hotel.currency, activeLanguage),
            ],
          };
        }
      }

      if (chosenQty !== null) {
        return handleAddItemWithQty({
          input,
          context,
          activeLanguage,
          entries: [{ item: pendingItem, qty: chosenQty }],
        });
      }
    }

    if (interactiveId === BOT_COMMAND_IDS.CART_CLEAR) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "MENU",
        nextContext: { languageSelected: true, menuView: "categories" },
        nextCart: null,
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "cart.cleared") },
          buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
        ],
      };
    }

    if (interactiveId === BOT_COMMAND_IDS.CART_SUMMARY) {
      if (cart.items.length === 0) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: { languageSelected: true, menuView: "categories" },
          nextCart: null,
          outboundActions: [
            { type: "send_text", body: t(activeLanguage, "cart.empty") },
            buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "CART",
        nextContext: { languageSelected: true, cartView: "summary" },
        nextCart: cart,
        outboundActions: [
          buildCartSummaryAction(cart, input.menu.items, input.hotel.currency, activeLanguage),
        ],
      };
    }

    if (interactiveId?.startsWith(BOT_COMMAND_IDS.CART_REMOVE_PREFIX)) {
      const removeId = interactiveId.slice(BOT_COMMAND_IDS.CART_REMOVE_PREFIX.length);
      const removedItem = input.menu.items.find((m) => m.id === removeId);
      const removedName = removedItem
        ? resolveTranslation(removedItem.translations, activeLanguage, "Item").name
        : "Item";
      const updatedCart = removeItemFromCart(cart, removeId);

      if (updatedCart.items.length === 0) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: { languageSelected: true, menuView: "categories" },
          nextCart: null,
          outboundActions: [
            {
              type: "send_text",
              body: `${t(activeLanguage, "cart.removedItem", { itemName: removedName })}\n${t(activeLanguage, "cart.empty")}`,
            },
            buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "CART",
        nextContext: { languageSelected: true, cartView: "summary" },
        nextCart: updatedCart,
        outboundActions: [
          {
            type: "send_text",
            body: t(activeLanguage, "cart.removedItem", { itemName: removedName }),
          },
          buildCartSummaryAction(
            updatedCart,
            input.menu.items,
            input.hotel.currency,
            activeLanguage
          ),
        ],
      };
    }

    if (interactiveId === BOT_COMMAND_IDS.CART_CONFIRM) {
      return proceedFromCartConfirm(input, activeLanguage);
    }

    if (textBody && textBody.trim().length > 0) {
      const cartCmd = parseCartCommand(textBody, cart.items, input.menu.items);

      if (cartCmd?.kind === "clear") {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: { languageSelected: true, menuView: "categories" },
          nextCart: null,
          outboundActions: [
            { type: "send_text", body: t(activeLanguage, "cart.cleared") },
            buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
          ],
        };
      }

      if (cartCmd?.kind === "add_more") {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "MENU",
          nextContext: { languageSelected: true, menuView: "categories" },
          nextCart: cart,
          outboundActions: [buildCategoriesListAction(input.menu.categories, activeLanguage, 0)],
        };
      }

      if (cartCmd?.kind === "confirm") {
        return proceedFromCartConfirm(input, activeLanguage);
      }

      if (cartCmd?.kind === "open_edit_list") {
        if (cart.items.length === 0) {
          return {
            markReadWaMessageId: input.inbound.waMessageId,
            nextState: "MENU",
            nextContext: { languageSelected: true, menuView: "categories" },
            nextCart: null,
            outboundActions: [
              { type: "send_text", body: t(activeLanguage, "cart.empty") },
              buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
            ],
          };
        }

        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "CART",
          nextContext: { languageSelected: true, cartView: "edit" },
          nextCart: cart,
          outboundActions: [
            buildCartEditListAction(cart, input.menu.items, input.hotel.currency, activeLanguage),
          ],
        };
      }

      if (cartCmd?.kind === "remove_item") {
        const removedItem = input.menu.items.find((m) => m.id === cartCmd.menuItemId);
        const removedName = removedItem
          ? resolveTranslation(removedItem.translations, activeLanguage, "Item").name
          : "Item";
        const updatedCart = removeItemFromCart(cart, cartCmd.menuItemId);

        if (updatedCart.items.length === 0) {
          return {
            markReadWaMessageId: input.inbound.waMessageId,
            nextState: "MENU",
            nextContext: { languageSelected: true, menuView: "categories" },
            nextCart: null,
            outboundActions: [
              {
                type: "send_text",
                body: `${t(activeLanguage, "cart.removedItem", { itemName: removedName })}\n${t(activeLanguage, "cart.empty")}`,
              },
              buildCategoriesListAction(input.menu.categories, activeLanguage, 0),
            ],
          };
        }

        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "CART",
          nextContext: { languageSelected: true, cartView: "summary" },
          nextCart: updatedCart,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "cart.removedItem", { itemName: removedName }),
            },
            buildCartSummaryAction(
              updatedCart,
              input.menu.items,
              input.hotel.currency,
              activeLanguage
            ),
          ],
        };
      }

      if (cartCmd?.kind === "remove_not_found") {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "CART",
          nextContext: { languageSelected: true, cartView: "summary" },
          nextCart: cart,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "cart.removeNotFound", { query: cartCmd.query }),
            },
            buildCartSummaryAction(cart, input.menu.items, input.hotel.currency, activeLanguage),
          ],
        };
      }

      return handleFreeTextOrderTurn({
        input,
        currentState: "CART",
        context,
        activeLanguage,
        textBody,
      });
    }
  }

  // State: ORDER_TYPE (Delivery or Dine-in only — Pickup is not offered)
  if (currentState === "ORDER_TYPE") {
    const cart = parseCart(input.conversation?.cart_json);
    const chosenType =
      interactiveId === BOT_COMMAND_IDS.ORDER_TYPE_DELIVERY
        ? "delivery"
        : interactiveId === BOT_COMMAND_IDS.ORDER_TYPE_DINE_IN
          ? "dine_in"
          : parseOrderTypeText(textBody);

    if (chosenType === "delivery") {
      const subtotal = calculateCartSubtotal(cart, input.menu.items);
      const minimumOrder = input.hotel.minimum_order ?? 0;

      if (minimumOrder > 0 && subtotal < minimumOrder) {
        const remaining = minimumOrder - subtotal;
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "CART",
          nextContext: { languageSelected: true, cartView: "summary" },
          nextCart: cart,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "cart.minimumNotReached", {
                minimumOrder: formatMoney(minimumOrder, input.hotel.currency),
                subtotal: formatMoney(subtotal, input.hotel.currency),
                remaining: formatMoney(remaining, input.hotel.currency),
              }),
            },
            buildCartSummaryAction(cart, input.menu.items, input.hotel.currency, activeLanguage),
          ],
        };
      }

      const savedAddress = input.customer.last_address?.trim();
      if (savedAddress) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "ADDRESS",
          nextContext: {
            languageSelected: true,
            orderType: "delivery",
            addressView: "reuse_prompt",
          },
          nextCart: cart,
          outboundActions: [
            buildReuseAddressPromptAction(savedAddress, input.hotel, subtotal, activeLanguage),
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "ADDRESS",
        nextContext: {
          languageSelected: true,
          orderType: "delivery",
          addressView: "awaiting_input",
        },
        nextCart: cart,
        outboundActions: [buildAskDeliveryAddressAction(input.hotel, subtotal, activeLanguage)],
      };
    }

    if (chosenType === "dine_in") {
      const subtotal = calculateCartSubtotal(cart, input.menu.items);
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "ADDRESS",
        nextContext: {
          languageSelected: true,
          orderType: "dine_in",
          addressView: "awaiting_input",
        },
        nextCart: cart,
        outboundActions: [buildAskDineInTableAction(subtotal, input.hotel.currency, activeLanguage)],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "ORDER_TYPE",
      nextContext: context,
      nextCart: cart,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
        buildOrderTypePromptAction(activeLanguage),
      ],
    };
  }

  // State: ADDRESS (Delivery address/location pin or Dine-in optional table note)
  if (currentState === "ADDRESS") {
    const cart = parseCart(input.conversation?.cart_json);
    const orderType = context.orderType ?? "delivery";

    if (orderType === "delivery") {
      const subtotal = calculateCartSubtotal(cart, input.menu.items);

      if (interactiveId === BOT_COMMAND_IDS.ADDR_REUSE && input.customer.last_address?.trim()) {
        const savedAddress = input.customer.last_address.trim();
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "PAYMENT_METHOD",
          nextContext: {
            languageSelected: true,
            orderType: "delivery",
            address: savedAddress,
            paymentView: "choose",
          },
          nextCart: cart,
          outboundActions: [
            buildPaymentMethodPromptAction(
              cart,
              input.menu.items,
              input.hotel,
              "delivery",
              activeLanguage
            ),
          ],
        };
      }

      if (interactiveId === BOT_COMMAND_IDS.ADDR_NEW) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "ADDRESS",
          nextContext: {
            languageSelected: true,
            orderType: "delivery",
            addressView: "awaiting_input",
          },
          nextCart: cart,
          outboundActions: [buildAskDeliveryAddressAction(input.hotel, subtotal, activeLanguage)],
        };
      }

      if (input.inbound.type === "location" && input.inbound.location) {
        const formatted = formatLocationAddress(input.inbound.location);
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "PAYMENT_METHOD",
          nextContext: {
            languageSelected: true,
            orderType: "delivery",
            address: formatted,
            paymentView: "choose",
          },
          nextCart: cart,
          sideEffects: [{ type: "update_customer_address", address: formatted }],
          outboundActions: [
            buildPaymentMethodPromptAction(
              cart,
              input.menu.items,
              input.hotel,
              "delivery",
              activeLanguage
            ),
          ],
        };
      }

      if (input.inbound.type === "text" && textBody) {
        const trimmed = textBody.trim();
        if (trimmed.length >= BOT_LIMITS.MIN_ADDRESS_LENGTH) {
          return {
            markReadWaMessageId: input.inbound.waMessageId,
            nextState: "PAYMENT_METHOD",
            nextContext: {
              languageSelected: true,
              orderType: "delivery",
              address: trimmed,
              paymentView: "choose",
            },
            nextCart: cart,
            sideEffects: [{ type: "update_customer_address", address: trimmed }],
            outboundActions: [
              buildPaymentMethodPromptAction(
                cart,
                input.menu.items,
                input.hotel,
                "delivery",
                activeLanguage
              ),
            ],
          };
        }

        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "ADDRESS",
          nextContext: {
            languageSelected: true,
            orderType: "delivery",
            addressView: "awaiting_input",
          },
          nextCart: cart,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "address.invalidDelivery", {
                minLength: BOT_LIMITS.MIN_ADDRESS_LENGTH,
              }),
            },
            buildAskDeliveryAddressAction(input.hotel, subtotal, activeLanguage),
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "ADDRESS",
        nextContext: context,
        nextCart: cart,
        outboundActions: [
          {
            type: "send_text",
            body: t(activeLanguage, "address.invalidDelivery", {
              minLength: BOT_LIMITS.MIN_ADDRESS_LENGTH,
            }),
          },
          ...repeatLastQuestionActions("ADDRESS", context, input, activeLanguage),
        ],
      };
    }

    // Dine-in table number/name (optional)
    if (interactiveId === BOT_COMMAND_IDS.ADDR_SKIP || isSkipText(textBody)) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "PAYMENT_METHOD",
        nextContext: {
          languageSelected: true,
          orderType: "dine_in",
          tableNote: null,
          paymentView: "choose",
        },
        nextCart: cart,
        outboundActions: [
          buildPaymentMethodPromptAction(
            cart,
            input.menu.items,
            input.hotel,
            "dine_in",
            activeLanguage
          ),
        ],
      };
    }

    if (input.inbound.type === "text" && textBody && textBody.trim().length > 0) {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "PAYMENT_METHOD",
        nextContext: {
          languageSelected: true,
          orderType: "dine_in",
          tableNote: textBody.trim(),
          paymentView: "choose",
        },
        nextCart: cart,
        outboundActions: [
          buildPaymentMethodPromptAction(
            cart,
            input.menu.items,
            input.hotel,
            "dine_in",
            activeLanguage
          ),
        ],
      };
    }

    const subtotal = calculateCartSubtotal(cart, input.menu.items);
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "ADDRESS",
      nextContext: context,
      nextCart: cart,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
        buildAskDineInTableAction(subtotal, input.hotel.currency, activeLanguage),
      ],
    };
  }

  // State: PAYMENT_METHOD
  if (currentState === "PAYMENT_METHOD") {
    const cart = parseCart(input.conversation?.cart_json);
    const orderType = context.orderType ?? "delivery";

    if (context.paymentView === "cod_confirm") {
      if (interactiveId === BOT_COMMAND_IDS.COD_CONFIRM || isFinalConfirmText(textBody)) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "PAYMENT_METHOD",
          nextContext: context,
          nextCart: cart,
          sideEffects: [
            {
              type: "create_cod_order",
              orderType,
              address: orderType === "delivery" ? context.address ?? null : null,
              note: orderType === "dine_in" ? buildDineInNote(context.tableNote) : null,
            },
          ],
          outboundActions: [],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "PAYMENT_METHOD",
        nextContext: context,
        nextCart: cart,
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
          buildCodConfirmSummaryAction(
            cart,
            input.menu.items,
            input.hotel,
            context,
            activeLanguage
          ),
        ],
      };
    }

    const chosenMethod =
      interactiveId === BOT_COMMAND_IDS.PAY_COD
        ? "cod"
        : interactiveId === BOT_COMMAND_IDS.PAY_ONLINE
          ? "online"
          : parsePaymentMethodText(textBody);

    if (chosenMethod === "cod") {
      const nextCtx: ConversationContext = {
        ...context,
        languageSelected: true,
        paymentMethod: "cod",
        paymentView: "cod_confirm",
      };
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "PAYMENT_METHOD",
        nextContext: nextCtx,
        nextCart: cart,
        outboundActions: [
          buildCodConfirmSummaryAction(
            cart,
            input.menu.items,
            input.hotel,
            nextCtx,
            activeLanguage
          ),
        ],
      };
    }

    if (chosenMethod === "online") {
      const { total } = computeCheckoutTotals(cart, input.menu.items, input.hotel, orderType);
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "AWAITING_SCREENSHOT",
        nextContext: {
          ...context,
          languageSelected: true,
          paymentMethod: "online",
          paymentView: undefined,
        },
        nextCart: cart,
        outboundActions: [buildOnlineInstructionsAction(input.hotel, total, activeLanguage)],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "PAYMENT_METHOD",
      nextContext: context,
      nextCart: cart,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
        buildPaymentMethodPromptAction(
          cart,
          input.menu.items,
          input.hotel,
          orderType,
          activeLanguage
        ),
      ],
    };
  }

  // State: AWAITING_SCREENSHOT (accepts image or PDF up to MAX_PROOF_FILE_BYTES)
  if (currentState === "AWAITING_SCREENSHOT") {
    const cart = parseCart(input.conversation?.cart_json);
    const orderType = context.orderType ?? "delivery";

    if (
      (input.inbound.type === "image" || input.inbound.type === "document") &&
      input.inbound.media?.id
    ) {
      const mimeHint = normalizeProofMimeType(input.inbound.media.mimeType);
      if (mimeHint && !ALLOWED_PROOF_MIME_TYPES.has(mimeHint)) {
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "AWAITING_SCREENSHOT",
          nextContext: context,
          nextCart: cart,
          outboundActions: [
            { type: "send_text", body: t(activeLanguage, "payment.invalidProofType") },
          ],
        };
      }

      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "AWAITING_SCREENSHOT",
        nextContext: context,
        nextCart: cart,
        sideEffects: [
          {
            type: "create_online_order_with_proof",
            orderType,
            address: orderType === "delivery" ? context.address ?? null : null,
            note: orderType === "dine_in" ? buildDineInNote(context.tableNote) : null,
            mediaId: input.inbound.media.id,
            mimeTypeHint: input.inbound.media.mimeType,
          },
        ],
        outboundActions: [],
      };
    }

    if (input.inbound.type === "image" || input.inbound.type === "document") {
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "AWAITING_SCREENSHOT",
        nextContext: context,
        nextCart: cart,
        outboundActions: [
          { type: "send_text", body: t(activeLanguage, "payment.invalidProofType") },
        ],
      };
    }

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "AWAITING_SCREENSHOT",
      nextContext: context,
      nextCart: cart,
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "payment.awaitingScreenshotReminder") },
      ],
    };
  }

  // State: CONFIRMED ("menu" and "cancel" are handled above; other text gets helpful reminder)
  if (currentState === "CONFIRMED") {
    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "CONFIRMED",
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [
        {
          type: "send_text",
          body: t(activeLanguage, "order.confirmedHelp", {
            orderNumber: context.lastOrderNumber ?? "",
          }),
        },
      ],
    };
  }

  // Unexpected or unimplemented input: reply with short help message and repeat last question
  const fallbackState: BotState = currentState ?? "MENU";
  return {
    markReadWaMessageId: input.inbound.waMessageId,
    nextState: fallbackState,
    nextContext: context,
    nextCart: input.conversation?.cart_json ?? null,
    outboundActions: [
      { type: "send_text", body: t(activeLanguage, "errors.unexpectedInput") },
      ...repeatLastQuestionActions(fallbackState, context, input, activeLanguage),
    ],
  };
}
