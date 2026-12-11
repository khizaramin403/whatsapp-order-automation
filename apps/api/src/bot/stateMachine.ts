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
} from "./menuBuilder";
import { detectBotCommand, normalizeBotInput } from "./normalize";
import {
  BOT_STATES,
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

function buildLanguagePromptAction(hotelName: string, currentLanguage: BotLanguage): BotOutboundAction {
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

/**
 * Pure, stateless WhatsApp bot state machine for Step 4.3:
 * - Language selection & runtime language switching
 * - Hotel welcome override + multilingual menu categories & paginated items
 * - Global commands ("menu", "language", "cancel", "agent") in en / ar / ur-Latn
 * - Unexpected input recovery + mark inbound as read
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
      setHumanUntil: new Date(now.getTime() + 30 * 60 * 1000),
      outboundActions: [
        { type: "send_text", body: t(activeLanguage, "commands.agentConnected") },
      ],
    };
  }

  // Global command / row: Cancel (resets conversation to the start)
  if (interactiveId === BOT_COMMAND_IDS.CMD_CANCEL || globalCommand === "cancel") {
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

  // Global command: "menu" shows the menu again at any state that allows it
  if (globalCommand === "menu" || interactiveId === BOT_COMMAND_IDS.CMD_CATEGORIES) {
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
      },
      nextCart: input.conversation?.cart_json ?? null,
      outboundActions: [buildCategoriesListAction(input.menu.categories, activeLanguage, 0)],
    };
  }

  // State: MENU (categories navigation, category selection, and pagination)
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
