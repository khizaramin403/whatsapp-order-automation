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
  is_active?: boolean;
  currency: string;
  default_language: string;
  timezone?: string;
  open_hours?: unknown;
  delivery_fee?: number;
  minimum_order?: number;
  delivery_area?: string | null;
  payment_instructions?: string | null;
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
  orderType?: "delivery" | "dine_in";
  address?: string | null;
  addressView?: "reuse_prompt" | "awaiting_input";
  tableNote?: string | null;
  paymentMethod?: "cod" | "online";
  paymentView?: "choose" | "cod_confirm";
  lastOrderId?: string | null;
  lastOrderNumber?: string | null;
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
  location?: {
    latitude: number;
    longitude: number;
    name?: string | null;
    address?: string | null;
  } | null;
  media?: {
    id: string;
    mimeType?: string | null;
    filename?: string | null;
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
    last_address?: string | null;
  };
  conversation: {
    state: string;
    cart_json: unknown;
    context_json: unknown;
    human_until: Date | null;
    updated_at?: Date;
  } | null;
  lastOrder?: {
    id: string;
    number: string;
    status: string;
  } | null;
  latestNotReceivedOnlineOrder?: {
    id: string;
    number: string;
  } | null;
  hotel: BotHotelSettings;
  menu: BotMenuData;
  inbound: InboundBotInput;
  now?: Date;
}

export type BotSideEffect =
  | {
      type: "update_customer_address";
      address: string;
    }
  | {
      type: "create_cod_order";
      orderType: "delivery" | "dine_in";
      address: string | null;
      note: string | null;
    }
  | {
      type: "create_online_order_with_proof";
      orderType: "delivery" | "dine_in";
      address: string | null;
      note: string | null;
      mediaId: string;
      mimeTypeHint?: string | null;
    }
  | {
      type: "cancel_last_order";
      orderId: string;
      orderNumber: string;
    }
  | {
      type: "reupload_payment_proof";
      orderId: string;
      orderNumber: string;
      mediaId: string;
      mimeTypeHint?: string | null;
    };

export interface BotStepResult {
  markReadWaMessageId?: string;
  nextState: BotState;
  nextContext: ConversationContext;
  nextCart: unknown;
  updateCustomerLanguage?: BotLanguage;
  setHumanUntil?: Date | null;
  outboundActions: BotOutboundAction[];
  sideEffects?: BotSideEffect[];
}
