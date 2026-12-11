import { normalizeE164 } from "../utils/mask";

export interface ParsedInboundMessage {
  phoneNumberId: string;
  waMessageId: string;
  fromPhone: string;
  customerName: string | null;
  type: string;
  body: string | null;
  timestamp?: string;
}

export interface ParsedWebhookStatus {
  phoneNumberId: string;
  waMessageId: string;
  status: string;
  recipientId: string;
}

export interface ParsedMessageEcho {
  phoneNumberId: string;
  waMessageId: string;
  toPhone: string;
  customerName: string | null;
  type: string;
  body: string | null;
  timestamp?: string;
}

export interface ParsedWhatsappWebhook {
  messages: ParsedInboundMessage[];
  statuses: ParsedWebhookStatus[];
  echoes: ParsedMessageEcho[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function extractMessageBody(type: string, msg: UnknownRecord): string | null {
  if (type === "text") {
    const textObj = msg.text;
    if (isRecord(textObj) && typeof textObj.body === "string") {
      return textObj.body;
    }
    return null;
  }

  if (type === "interactive") {
    const interactive = msg.interactive;
    if (!isRecord(interactive)) return null;

    const interactiveType = asNonEmptyString(interactive.type);
    if (interactiveType === "button_reply" && isRecord(interactive.button_reply)) {
      return JSON.stringify({
        kind: "button_reply",
        id: asNonEmptyString(interactive.button_reply.id) ?? "",
        title: asNonEmptyString(interactive.button_reply.title) ?? "",
      });
    }

    if (interactiveType === "list_reply" && isRecord(interactive.list_reply)) {
      return JSON.stringify({
        kind: "list_reply",
        id: asNonEmptyString(interactive.list_reply.id) ?? "",
        title: asNonEmptyString(interactive.list_reply.title) ?? "",
        ...(asNonEmptyString(interactive.list_reply.description)
          ? { description: asNonEmptyString(interactive.list_reply.description) }
          : {}),
      });
    }

    return JSON.stringify(interactive);
  }

  if (type === "image") {
    const image = msg.image;
    if (!isRecord(image)) return null;
    return JSON.stringify({
      id: asNonEmptyString(image.id),
      mimeType: asNonEmptyString(image.mime_type),
      sha256: asNonEmptyString(image.sha256),
      caption: typeof image.caption === "string" ? image.caption : null,
    });
  }

  if (type === "location") {
    const location = msg.location;
    if (!isRecord(location)) return null;
    return JSON.stringify({
      latitude: typeof location.latitude === "number" ? location.latitude : null,
      longitude: typeof location.longitude === "number" ? location.longitude : null,
      name: asNonEmptyString(location.name),
      address: asNonEmptyString(location.address),
    });
  }

  // Other message types (audio, video, sticker, document, reaction, etc.) are stored for auditability
  const rawPayload = msg[type];
  if (rawPayload !== undefined) {
    try {
      return typeof rawPayload === "string" ? rawPayload : JSON.stringify(rawPayload);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Parse Meta WhatsApp Cloud API webhook payload into normalized inbound messages and statuses.
 * Never throws on unexpected or partial payloads.
 */
export function parseWhatsappWebhookPayload(payload: unknown): ParsedWhatsappWebhook {
  const messages: ParsedInboundMessage[] = [];
  const statuses: ParsedWebhookStatus[] = [];
  const echoes: ParsedMessageEcho[] = [];

  if (!isRecord(payload) || !Array.isArray(payload.entry)) {
    return { messages, statuses, echoes };
  }

  for (const entry of payload.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) {
      continue;
    }

    for (const change of entry.changes) {
      if (!isRecord(change) || !isRecord(change.value)) {
        continue;
      }

      const value = change.value;
      const metadata = isRecord(value.metadata) ? value.metadata : null;
      const phoneNumberId = metadata ? asNonEmptyString(metadata.phone_number_id) : null;

      if (!phoneNumberId) {
        continue;
      }

      // Build map of contact names keyed by E.164 phone
      const contactNameByPhone = new Map<string, string>();
      let fallbackContactName: string | null = null;

      if (Array.isArray(value.contacts)) {
        for (const contact of value.contacts) {
          if (!isRecord(contact)) continue;
          const profileName = isRecord(contact.profile)
            ? asNonEmptyString(contact.profile.name)
            : null;
          if (!profileName) continue;

          if (!fallbackContactName) {
            fallbackContactName = profileName;
          }

          const waId = asNonEmptyString(contact.wa_id);
          if (waId) {
            contactNameByPhone.set(normalizeE164(waId), profileName);
          }
        }
      }

      if (Array.isArray(value.messages)) {
        for (const rawMsg of value.messages) {
          if (!isRecord(rawMsg)) continue;

          const waMessageId = asNonEmptyString(rawMsg.id);
          const fromRaw = asNonEmptyString(rawMsg.from);
          if (!waMessageId || !fromRaw) {
            continue;
          }

          const fromPhone = normalizeE164(fromRaw);
          if (!fromPhone) {
            continue;
          }

          const msgType = asNonEmptyString(rawMsg.type) ?? "unknown";
          const customerName = contactNameByPhone.get(fromPhone) ?? fallbackContactName ?? null;
          const body = extractMessageBody(msgType, rawMsg);
          const timestamp = asNonEmptyString(rawMsg.timestamp) ?? undefined;

          messages.push({
            phoneNumberId,
            waMessageId,
            fromPhone,
            customerName,
            type: msgType,
            body,
            timestamp,
          });
        }
      }

      if (Array.isArray(value.statuses)) {
        for (const rawStatus of value.statuses) {
          if (!isRecord(rawStatus)) continue;
          const waMessageId = asNonEmptyString(rawStatus.id);
          const status = asNonEmptyString(rawStatus.status);
          const recipientId = asNonEmptyString(rawStatus.recipient_id);
          if (!waMessageId || !status) continue;

          statuses.push({
            phoneNumberId,
            waMessageId,
            status,
            recipientId: recipientId ? normalizeE164(recipientId) : "",
          });
        }
      }

      // Meta Coexistence mode: owner replies sent directly from the WhatsApp Business app
      // arrive on the `smb_message_echoes` field with `value.message_echoes[]`.
      const changeField = asNonEmptyString(change.field);
      if (
        (changeField === "smb_message_echoes" || Array.isArray(value.message_echoes)) &&
        Array.isArray(value.message_echoes)
      ) {
        const fallbackContactWaId =
          Array.isArray(value.contacts) && isRecord(value.contacts[0])
            ? asNonEmptyString(value.contacts[0].wa_id)
            : null;

        for (const rawEcho of value.message_echoes) {
          if (!isRecord(rawEcho)) continue;

          const waMessageId = asNonEmptyString(rawEcho.id);
          const toRaw = asNonEmptyString(rawEcho.to) ?? fallbackContactWaId;
          if (!waMessageId || !toRaw) continue;

          const toPhone = normalizeE164(toRaw);
          if (!toPhone) continue;

          const msgType = asNonEmptyString(rawEcho.type) ?? "unknown";
          const customerName = contactNameByPhone.get(toPhone) ?? fallbackContactName ?? null;
          const body = extractMessageBody(msgType, rawEcho);
          const timestamp = asNonEmptyString(rawEcho.timestamp) ?? undefined;

          echoes.push({
            phoneNumberId,
            waMessageId,
            toPhone,
            customerName,
            type: msgType,
            body,
            timestamp,
          });
        }
      }
    }
  }

  return { messages, statuses, echoes };
}
