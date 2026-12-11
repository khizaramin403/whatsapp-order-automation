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
import { BOT_LIMITS } from "./constants";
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

const SUPPORTED_INBOUND_TYPES = new Set(["text", "interactive", "image", "location"]);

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

  // No match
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

/**
 * Pure, stateless WhatsApp bot state machine for Steps 4.3 & 4.4:
 * - Language selection & runtime language switching
 * - Hotel welcome override + multilingual menu categories & paginated items
 * - Item quantity selection, cart summary, cart editing (remove/clear), and free-text order parsing
 * - Global commands ("menu", "language", "cancel", "agent") in en / ar / ur-Latn
 */
export function processBotTurn(input: BotTurnInput): BotStepResult {
  const now = input.now ?? new Date();
  const context = parseContext(input.conversation?.context_json);
  const currentState = asValidBotState(input.conversation?.state);
  const customerHasLanguage =
    Boolean(input.customer.language && input.customer.language.trim().length > 0) &&
    (Boolean(input.conversation) || context.languageSelected === true);

  const activeLanguage = normalizeBotLanguage(
    input.customer.language || input.hotel.default_language
  );

  // Ignore unsupported message types (stickers, reactions, audio, etc.) without crashing
  if (!SUPPORTED_INBOUND_TYPES.has(input.inbound.type)) {
    return {
      nextState: currentState ?? (customerHasLanguage ? "MENU" : "LANGUAGE"),
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [],
    };
  }

  const interactiveId = input.inbound.interactive?.id;
  const textBody = input.inbound.text;
  const globalCommand = detectBotCommand(textBody);

  // While in HUMAN state, stay silent unless the customer explicitly sends Cancel
  if (currentState === "HUMAN") {
    if (interactiveId === BOT_COMMAND_IDS.CMD_CANCEL || globalCommand === "cancel") {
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

    return {
      markReadWaMessageId: input.inbound.waMessageId,
      nextState: "HUMAN",
      nextContext: context,
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [],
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

  // State: LANGUAGE (waiting for English / Roman Urdu / العربية selection)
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
        ...context,
        languageSelected: true,
        menuView: "categories",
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

  // State: MENU (categories navigation, item selection, pagination, and free-text orders)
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

    // Free-text order or cart-edit command while in MENU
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

  // State: CART (awaiting quantity, cart summary, cart edit, confirm, or free-text additions)
  if (currentState === "CART") {
    const cart = parseCart(input.conversation?.cart_json);

    // Awaiting quantity for a selected item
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

    // Cart interactive button/list actions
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
      return {
        markReadWaMessageId: input.inbound.waMessageId,
        nextState: "ORDER_TYPE",
        nextContext: { languageSelected: true },
        nextCart: cart,
        outboundActions: [
          {
            type: "send_text",
            body: t(activeLanguage, "cart.confirmedPlaceholder", {
              subtotal: formatMoney(subtotal, input.hotel.currency),
            }),
          },
        ],
      };
    }

    // Typed commands or free-text item additions while in CART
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
        return {
          markReadWaMessageId: input.inbound.waMessageId,
          nextState: "ORDER_TYPE",
          nextContext: { languageSelected: true },
          nextCart: cart,
          outboundActions: [
            {
              type: "send_text",
              body: t(activeLanguage, "cart.confirmedPlaceholder", {
                subtotal: formatMoney(subtotal, input.hotel.currency),
              }),
            },
          ],
        };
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

      // Otherwise treat free text in CART summary as an attempt to add more items
      return handleFreeTextOrderTurn({
        input,
        currentState: "CART",
        context,
        activeLanguage,
        textBody,
      });
    }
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
