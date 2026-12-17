import crypto from "crypto";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { META_ERROR_CODES, WHATSAPP_LIMITS } from "./constants";
import {
  DownloadMediaInput,
  DownloadedMedia,
  IWhatsappClient,
  MarkAsReadInput,
  SendButtonsInput,
  SendListInput,
  SendTextInput,
  WhatsappSendResult,
} from "./client.interface";
import {
  WhatsappPermanentError,
  WhatsappTokenError,
  WhatsappTransientError,
  WhatsappValidationError,
} from "./errors";

export type FetchLike = typeof fetch;

export interface MetaWhatsappClientOptions {
  graphBaseUrl?: string;
  apiVersion?: string;
  fetchFn?: FetchLike;
  smokeTest?: boolean;
}

interface MetaGraphErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

interface MetaMessagesResponse {
  messages?: Array<{ id?: string }>;
}

interface MetaMediaMetadataResponse {
  url?: string;
  mime_type?: string;
  sha256?: string;
  file_size?: number;
}

/**
 * Truncates text to fit within `maxChars` without splitting Unicode surrogate pairs.
 */
export function truncateWhatsappText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  const codePoints = Array.from(trimmed);
  if (codePoints.length <= maxChars) {
    return trimmed;
  }
  if (maxChars <= 3) {
    return codePoints.slice(0, maxChars).join("");
  }
  return `${codePoints.slice(0, maxChars - 3).join("")}...`;
}

/**
 * Checks whether the 24-hour customer service window is open based on the last inbound message timestamp.
 */
export function isCustomerWindowOpen(
  lastInboundAt: Date | null | undefined,
  now: Date = new Date()
): boolean {
  if (!lastInboundAt) {
    return false;
  }
  const elapsedMs = now.getTime() - lastInboundAt.getTime();
  return elapsedMs >= 0 && elapsedMs < WHATSAPP_LIMITS.CUSTOMER_SERVICE_WINDOW_MS;
}

function assertNonEmpty(value: string | undefined, label: string): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    throw new WhatsappValidationError(`${label} is required and cannot be empty`);
  }
  return trimmed;
}

function stripLeadingPlusForMeta(phone: string): string {
  return phone.trim().replace(/^\+/, "");
}

export function buildTextPayload(input: { to: string; body: string; previewUrl?: boolean }) {
  const to = stripLeadingPlusForMeta(assertNonEmpty(input.to, "Recipient phone"));
  const body = assertNonEmpty(input.body, "Text message body");

  if (Array.from(body).length > WHATSAPP_LIMITS.TEXT_BODY_MAX_CHARS) {
    throw new WhatsappValidationError(
      `Text message body exceeds ${WHATSAPP_LIMITS.TEXT_BODY_MAX_CHARS} characters`
    );
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: {
      preview_url: Boolean(input.previewUrl),
      body,
    },
  };
}

export function buildButtonsPayload(input: {
  to: string;
  body: string;
  buttons: Array<{ id: string; title: string }>;
  headerText?: string;
  footerText?: string;
}) {
  const to = stripLeadingPlusForMeta(assertNonEmpty(input.to, "Recipient phone"));
  const body = assertNonEmpty(input.body, "Interactive buttons body");

  if (Array.from(body).length > WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS) {
    throw new WhatsappValidationError(
      `Interactive buttons body exceeds ${WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS} characters`
    );
  }

  if (!Array.isArray(input.buttons) || input.buttons.length === 0) {
    throw new WhatsappValidationError("At least 1 reply button is required");
  }

  if (input.buttons.length > WHATSAPP_LIMITS.REPLY_BUTTONS_MAX_COUNT) {
    throw new WhatsappValidationError(
      `Reply buttons cannot exceed ${WHATSAPP_LIMITS.REPLY_BUTTONS_MAX_COUNT} buttons`
    );
  }

  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();

  const formattedButtons = input.buttons.map((btn, index) => {
    const id = assertNonEmpty(btn.id, `Button[${index}].id`);
    if (Array.from(id).length > WHATSAPP_LIMITS.REPLY_BUTTON_ID_MAX_CHARS) {
      throw new WhatsappValidationError(
        `Button[${index}].id exceeds ${WHATSAPP_LIMITS.REPLY_BUTTON_ID_MAX_CHARS} characters`
      );
    }
    if (seenIds.has(id)) {
      throw new WhatsappValidationError(`Duplicate reply button id: ${id}`);
    }
    seenIds.add(id);

    const rawTitle = assertNonEmpty(btn.title, `Button[${index}].title`);
    const title = truncateWhatsappText(rawTitle, WHATSAPP_LIMITS.REPLY_BUTTON_TITLE_MAX_CHARS);
    if (seenTitles.has(title)) {
      throw new WhatsappValidationError(`Duplicate reply button title after truncation: ${title}`);
    }
    seenTitles.add(title);

    return {
      type: "reply" as const,
      reply: { id, title },
    };
  });

  const interactive: Record<string, unknown> = {
    type: "button",
    body: { text: body },
    action: { buttons: formattedButtons },
  };

  if (input.headerText && input.headerText.trim().length > 0) {
    interactive.header = {
      type: "text",
      text: truncateWhatsappText(input.headerText, WHATSAPP_LIMITS.INTERACTIVE_HEADER_TEXT_MAX_CHARS),
    };
  }

  if (input.footerText && input.footerText.trim().length > 0) {
    interactive.footer = {
      text: truncateWhatsappText(input.footerText, WHATSAPP_LIMITS.INTERACTIVE_FOOTER_TEXT_MAX_CHARS),
    };
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive,
  };
}

export function buildListPayload(input: {
  to: string;
  body: string;
  buttonText: string;
  sections: Array<{
    title?: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }>;
  headerText?: string;
  footerText?: string;
}) {
  const to = stripLeadingPlusForMeta(assertNonEmpty(input.to, "Recipient phone"));
  const body = assertNonEmpty(input.body, "Interactive list body");

  if (Array.from(body).length > WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS) {
    throw new WhatsappValidationError(
      `Interactive list body exceeds ${WHATSAPP_LIMITS.INTERACTIVE_BODY_TEXT_MAX_CHARS} characters`
    );
  }

  const button = truncateWhatsappText(
    assertNonEmpty(input.buttonText, "List buttonText"),
    WHATSAPP_LIMITS.LIST_BUTTON_TEXT_MAX_CHARS
  );

  if (!Array.isArray(input.sections) || input.sections.length === 0) {
    throw new WhatsappValidationError("At least 1 list section is required");
  }

  if (input.sections.length > WHATSAPP_LIMITS.LIST_SECTIONS_MAX_COUNT) {
    throw new WhatsappValidationError(
      `Interactive list cannot exceed ${WHATSAPP_LIMITS.LIST_SECTIONS_MAX_COUNT} sections`
    );
  }

  let totalRows = 0;
  const seenRowIds = new Set<string>();
  const requiresSectionTitle = input.sections.length > 1;

  const formattedSections = input.sections.map((section, sIdx) => {
    if (!Array.isArray(section.rows) || section.rows.length === 0) {
      throw new WhatsappValidationError(`List section[${sIdx}] must contain at least 1 row`);
    }

    totalRows += section.rows.length;
    if (totalRows > WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL) {
      throw new WhatsappValidationError(
        `Interactive list cannot exceed ${WHATSAPP_LIMITS.LIST_ROWS_MAX_TOTAL} total rows across all sections`
      );
    }

    const sectionTitleRaw = section.title?.trim();
    if (requiresSectionTitle && !sectionTitleRaw) {
      throw new WhatsappValidationError(
        `List section[${sIdx}].title is required when multiple sections are present`
      );
    }

    const formattedRows = section.rows.map((row, rIdx) => {
      const id = assertNonEmpty(row.id, `List section[${sIdx}].rows[${rIdx}].id`);
      if (Array.from(id).length > WHATSAPP_LIMITS.LIST_ROW_ID_MAX_CHARS) {
        throw new WhatsappValidationError(
          `List row id exceeds ${WHATSAPP_LIMITS.LIST_ROW_ID_MAX_CHARS} characters`
        );
      }
      if (seenRowIds.has(id)) {
        throw new WhatsappValidationError(`Duplicate list row id: ${id}`);
      }
      seenRowIds.add(id);

      const title = truncateWhatsappText(
        assertNonEmpty(row.title, `List section[${sIdx}].rows[${rIdx}].title`),
        WHATSAPP_LIMITS.LIST_ROW_TITLE_MAX_CHARS
      );

      const description =
        row.description && row.description.trim().length > 0
          ? truncateWhatsappText(row.description, WHATSAPP_LIMITS.LIST_ROW_DESCRIPTION_MAX_CHARS)
          : undefined;

      return {
        id,
        title,
        ...(description !== undefined ? { description } : {}),
      };
    });

    return {
      ...(sectionTitleRaw
        ? {
            title: truncateWhatsappText(
              sectionTitleRaw,
              WHATSAPP_LIMITS.LIST_SECTION_TITLE_MAX_CHARS
            ),
          }
        : {}),
      rows: formattedRows,
    };
  });

  const interactive: Record<string, unknown> = {
    type: "list",
    body: { text: body },
    action: {
      button,
      sections: formattedSections,
    },
  };

  if (input.headerText && input.headerText.trim().length > 0) {
    interactive.header = {
      type: "text",
      text: truncateWhatsappText(input.headerText, WHATSAPP_LIMITS.INTERACTIVE_HEADER_TEXT_MAX_CHARS),
    };
  }

  if (input.footerText && input.footerText.trim().length > 0) {
    interactive.footer = {
      text: truncateWhatsappText(input.footerText, WHATSAPP_LIMITS.INTERACTIVE_FOOTER_TEXT_MAX_CHARS),
    };
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive,
  };
}

export class MetaWhatsappClient implements IWhatsappClient {
  private readonly graphBaseUrl: string;
  private readonly apiVersion: string;
  private readonly fetchFn: FetchLike;
  private readonly smokeTest: boolean;

  constructor(options: MetaWhatsappClientOptions = {}) {
    this.graphBaseUrl = (options.graphBaseUrl ?? env.WA_GRAPH_BASE_URL).replace(/\/+$/, "");
    this.apiVersion = options.apiVersion ?? env.WA_API_VERSION;
    this.fetchFn = options.fetchFn ?? fetch;
    this.smokeTest = options.smokeTest ?? env.SMOKE_TEST;
  }

  private messagesUrl(phoneNumberId: string): string {
    return `${this.graphBaseUrl}/${this.apiVersion}/${phoneNumberId}/messages`;
  }

  private mediaMetadataUrl(mediaId: string): string {
    return `${this.graphBaseUrl}/${this.apiVersion}/${mediaId}`;
  }

  private checkWindowOrLog(
    lastInboundAt: Date | null,
    meta: { restaurantId?: string; customerId?: string; messageType: string }
  ): boolean {
    if (isCustomerWindowOpen(lastInboundAt)) {
      return true;
    }

    logger.warn(
      {
        restaurantId: meta.restaurantId,
        customerId: meta.customerId,
        messageType: meta.messageType,
        lastInboundAt: lastInboundAt ? lastInboundAt.toISOString() : null,
      },
      "Refusing free-form WhatsApp message: 24-hour customer service window is closed"
    );
    return false;
  }

  private async throwForMetaError(res: Response): Promise<never> {
    let body: MetaGraphErrorBody | null;
    try {
      body = (await res.json()) as MetaGraphErrorBody;
    } catch {
      body = null;
    }

    const metaCode = body?.error?.code;
    const metaMessage = body?.error?.message || `Meta Graph API returned HTTP ${res.status}`;

    if (
      res.status === 401 ||
      metaCode === META_ERROR_CODES.INVALID_OR_EXPIRED_TOKEN ||
      body?.error?.type === "OAuthException"
    ) {
      throw new WhatsappTokenError(metaMessage, res.status, metaCode);
    }

    if (
      res.status === 429 ||
      res.status >= 500 ||
      (metaCode !== undefined && META_ERROR_CODES.RATE_LIMIT_THROUGHPUT.includes(metaCode)) ||
      (metaCode !== undefined && META_ERROR_CODES.TRANSIENT_SERVER_CODES.includes(metaCode))
    ) {
      throw new WhatsappTransientError(metaMessage, res.status, metaCode);
    }

    throw new WhatsappPermanentError(metaMessage, res.status, metaCode);
  }

  private async postMessage(
    phoneNumberId: string,
    accessToken: string,
    payload: Record<string, unknown>
  ): Promise<string> {
    assertNonEmpty(phoneNumberId, "phoneNumberId");
    assertNonEmpty(accessToken, "accessToken");

    if (
      this.smokeTest ||
      (typeof payload.to === "string" && payload.to.startsWith("000555"))
    ) {
      logger.info(
        { phoneNumberId, type: payload.type, smokeTest: this.smokeTest },
        "Skipping outgoing WhatsApp Meta API call (SMOKE_TEST or reserved fake phone)"
      );
      return `wamid.smoke.${crypto.randomUUID()}`;
    }

    let res: Response;
    try {
      res = await this.fetchFn(this.messagesUrl(phoneNumberId), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new WhatsappTransientError(
        `Network error calling WhatsApp Cloud API: ${(err as Error).message}`
      );
    }

    if (!res.ok) {
      await this.throwForMetaError(res);
    }

    const data = (await res.json()) as MetaMessagesResponse;
    const waMessageId = data.messages?.[0]?.id;
    if (!waMessageId) {
      throw new WhatsappTransientError("WhatsApp Cloud API response missing messages[0].id");
    }

    return waMessageId;
  }

  async sendText(input: SendTextInput): Promise<WhatsappSendResult> {
    if (
      !this.checkWindowOrLog(input.lastInboundAt, {
        restaurantId: input.restaurantId,
        customerId: input.customerId,
        messageType: "text",
      })
    ) {
      return { status: "window_closed" };
    }

    const payload = buildTextPayload({
      to: input.to,
      body: input.body,
      previewUrl: input.previewUrl,
    });
    const waMessageId = await this.postMessage(input.phoneNumberId, input.accessToken, payload);
    return { status: "sent", waMessageId };
  }

  async sendButtons(input: SendButtonsInput): Promise<WhatsappSendResult> {
    if (
      !this.checkWindowOrLog(input.lastInboundAt, {
        restaurantId: input.restaurantId,
        customerId: input.customerId,
        messageType: "interactive:button",
      })
    ) {
      return { status: "window_closed" };
    }

    const payload = buildButtonsPayload({
      to: input.to,
      body: input.body,
      buttons: input.buttons,
      headerText: input.headerText,
      footerText: input.footerText,
    });
    const waMessageId = await this.postMessage(input.phoneNumberId, input.accessToken, payload);
    return { status: "sent", waMessageId };
  }

  async sendList(input: SendListInput): Promise<WhatsappSendResult> {
    if (
      !this.checkWindowOrLog(input.lastInboundAt, {
        restaurantId: input.restaurantId,
        customerId: input.customerId,
        messageType: "interactive:list",
      })
    ) {
      return { status: "window_closed" };
    }

    const payload = buildListPayload({
      to: input.to,
      body: input.body,
      buttonText: input.buttonText,
      sections: input.sections,
      headerText: input.headerText,
      footerText: input.footerText,
    });
    const waMessageId = await this.postMessage(input.phoneNumberId, input.accessToken, payload);
    return { status: "sent", waMessageId };
  }

  async markAsRead(input: MarkAsReadInput): Promise<{ success: boolean }> {
    const phoneNumberId = assertNonEmpty(input.phoneNumberId, "phoneNumberId");
    const accessToken = assertNonEmpty(input.accessToken, "accessToken");
    const waMessageId = assertNonEmpty(input.waMessageId, "waMessageId");

    if (this.smokeTest) {
      logger.info({ phoneNumberId }, "Skipping WhatsApp markAsRead Meta API call (SMOKE_TEST)");
      return { success: true };
    }

    let res: Response;
    try {
      res = await this.fetchFn(this.messagesUrl(phoneNumberId), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          status: "read",
          message_id: waMessageId,
        }),
      });
    } catch (err) {
      throw new WhatsappTransientError(
        `Network error marking WhatsApp message as read: ${(err as Error).message}`
      );
    }

    if (!res.ok) {
      await this.throwForMetaError(res);
    }

    return { success: true };
  }

  async downloadMedia(input: DownloadMediaInput): Promise<DownloadedMedia> {
    const accessToken = assertNonEmpty(input.accessToken, "accessToken");
    const mediaId = assertNonEmpty(input.mediaId, "mediaId");

    let metaRes: Response;
    try {
      metaRes = await this.fetchFn(this.mediaMetadataUrl(mediaId), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch (err) {
      throw new WhatsappTransientError(
        `Network error fetching WhatsApp media metadata: ${(err as Error).message}`
      );
    }

    if (!metaRes.ok) {
      await this.throwForMetaError(metaRes);
    }

    const meta = (await metaRes.json()) as MetaMediaMetadataResponse;
    if (!meta.url) {
      throw new WhatsappPermanentError("WhatsApp media metadata response missing download url");
    }

    let fileRes: Response;
    try {
      fileRes = await this.fetchFn(meta.url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch (err) {
      throw new WhatsappTransientError(
        `Network error downloading WhatsApp media bytes: ${(err as Error).message}`
      );
    }

    if (!fileRes.ok) {
      await this.throwForMetaError(fileRes);
    }

    const MAX_MEDIA_DOWNLOAD_BYTES = 25 * 1024 * 1024;
    const contentLengthHeader = fileRes.headers.get("content-length");
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_MEDIA_DOWNLOAD_BYTES) {
      throw new WhatsappPermanentError(
        `WhatsApp media file exceeds maximum download size (${MAX_MEDIA_DOWNLOAD_BYTES} bytes)`
      );
    }

    const arrayBuffer = await fileRes.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_MEDIA_DOWNLOAD_BYTES) {
      throw new WhatsappPermanentError(
        `WhatsApp media file exceeds maximum download size (${MAX_MEDIA_DOWNLOAD_BYTES} bytes)`
      );
    }
    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType: meta.mime_type || fileRes.headers.get("content-type") || "application/octet-stream",
      sha256: meta.sha256,
      fileSize: meta.file_size,
    };
  }
}

export const metaWhatsappClient = new MetaWhatsappClient();
