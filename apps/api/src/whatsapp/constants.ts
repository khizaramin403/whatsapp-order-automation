/**
 * Meta WhatsApp Cloud API limits and constants.
 *
 * Documentation sources:
 * - Text Messages: https://developers.facebook.com/docs/whatsapp/cloud-api/messages/text-messages
 * - Interactive Messages: https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-messages
 * - Interactive Reply Buttons: https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-reply-buttons-messages
 * - Interactive List Messages: https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-list-messages
 * - Customer Service Windows: https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages#customer-service-windows
 */
export const WHATSAPP_LIMITS = {
  // Text messages (Text Messages doc)
  TEXT_BODY_MAX_CHARS: 4096,

  // Shared interactive message limits (Interactive Messages doc)
  INTERACTIVE_HEADER_TEXT_MAX_CHARS: 60,
  INTERACTIVE_BODY_TEXT_MAX_CHARS: 1024,
  INTERACTIVE_FOOTER_TEXT_MAX_CHARS: 60,

  // Reply buttons limits (Interactive Reply Buttons doc)
  REPLY_BUTTONS_MAX_COUNT: 3,
  REPLY_BUTTON_TITLE_MAX_CHARS: 20,
  REPLY_BUTTON_ID_MAX_CHARS: 256,

  // Interactive list limits (Interactive List Messages doc)
  LIST_BUTTON_TEXT_MAX_CHARS: 20,
  LIST_SECTIONS_MAX_COUNT: 10,
  LIST_ROWS_MAX_TOTAL: 10,
  LIST_SECTION_TITLE_MAX_CHARS: 24,
  LIST_ROW_TITLE_MAX_CHARS: 24,
  LIST_ROW_DESCRIPTION_MAX_CHARS: 72,
  LIST_ROW_ID_MAX_CHARS: 200,

  // 24-hour customer service window for free-form messages (Send Messages Guide)
  CUSTOMER_SERVICE_WINDOW_HOURS: 24,
  CUSTOMER_SERVICE_WINDOW_MS: 24 * 60 * 60 * 1000,
} as const;

/**
 * Meta Graph API error codes mapped by retryability.
 * Source: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
export const META_ERROR_CODES = {
  INVALID_OR_EXPIRED_TOKEN: 190,
  RATE_LIMIT_THROUGHPUT: [130429, 131048, 131056, 80007, 4, 17] as readonly number[],
  TRANSIENT_SERVER_CODES: [1, 2] as readonly number[],
} as const;
