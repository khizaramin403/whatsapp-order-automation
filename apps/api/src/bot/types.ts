import type { ListSectionOption, ReplyButtonOption } from "../whatsapp/client.interface";
import type { BotLanguage, HotelBotOverrides } from "./i18n";

export const BOT_STATES = [
  "LANGUAGE",
  "MENU",
  "CART",
  "ORDER_TYPE",
  "ADDRESS",
  "PAYMENT_METHOD",
  "AWAITING_SCREENSHOT",
  "CONFIRMED",
  "HUMAN",
] as const;

export type BotState = (typeof BOT_STATES)[number];

export interface MenuTranslationRecord {
  language: string;
  name: string;
  description: string | null;
  aliases: string[];
}

export interface BotMenuCategory {
  id: string;
  sort_order: number;
  translations: MenuTranslationRecord[];
}

export interface BotMenuItem {
  id: string;
  category_id: string;
  price: number;
  is_available: boolean;
  sort_order: number;
  translations: MenuTranslationRecord[];
}

export interface BotMenuData {
  categories: BotMenuCategory[];
  items: BotMenuItem[];
}

export interface BotHotelSettings extends HotelBotOverrides {
  id: string;
  currency: string;
  default_language: string;
}

export interface BotCartItem {
  menuItemId: string;
  qty: number;
}

export interface BotCart {
  items: BotCartItem[];
}

export interface ConversationContext {
  languageSelected?: boolean;
  menuView?: "categories" | "items";
  selectedCategoryId?: string;
  categoryPageOffset?: number;
  itemPageOffset?: number;
  cartView?: "awaiting_qty" | "summary" | "edit" | "ambiguous";
  pendingItemId?: string;
  pendingQty?: number | null;
  ambiguousCandidateIds?: string[];
  ambiguousQuery?: string;
}

export interface InboundBotInput {
  waMessageId: string;
  type: string;
  text?: string | null;
  interactive?: {
    kind: "button_reply" | "list_reply";
    id: string;
    title: string;
  } | null;
}

export type BotOutboundAction =
  | {
      type: "send_text";
      body: string;
    }
  | {
      type: "send_buttons";
      body: string;
      buttons: ReplyButtonOption[];
      headerText?: string;
      footerText?: string;
    }
  | {
      type: "send_list";
      body: string;
      buttonText: string;
      sections: ListSectionOption[];
      headerText?: string;
      footerText?: string;
    };

export interface BotTurnInput {
  customer: {
    id: string;
    language: string;
  };
  conversation: {
    state: string;
    cart_json: unknown;
    context_json: unknown;
    human_until: Date | null;
  } | null;
  hotel: BotHotelSettings;
  menu: BotMenuData;
  inbound: InboundBotInput;
  now?: Date;
}

export interface BotStepResult {
  markReadWaMessageId?: string;
  nextState: BotState;
  nextContext: ConversationContext;
  nextCart: unknown;
  updateCustomerLanguage?: BotLanguage;
  setHumanUntil?: Date | null;
  outboundActions: BotOutboundAction[];
}
