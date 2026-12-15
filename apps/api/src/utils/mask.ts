/**
 * Mask a phone number for safe logging (e.g. +923001234567 -> +92300****567).
 */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "[unknown]";
  const cleaned = phone.trim();
  if (cleaned.length <= 4) return "****";
  if (cleaned.length <= 8) {
    return `${cleaned.slice(0, 2)}****${cleaned.slice(-2)}`;
  }
  const prefixLen = cleaned.startsWith("+") ? 6 : 5;
  return `${cleaned.slice(0, prefixLen)}****${cleaned.slice(-3)}`;
}

/**
 * Mask a secret or access token for safe logging.
 */
export function maskToken(token: string | null | undefined): string {
  if (!token) return "[empty]";
  const cleaned = token.trim();
  if (cleaned.length <= 8) return "****";
  return `${cleaned.slice(0, 4)}****${cleaned.slice(-4)}`;
}

/**
 * Normalize a WhatsApp phone number / wa_id into E.164 format (+923001234567).
 */
export function normalizeE164(phone: string): string {
  const digitsAndPlus = phone.replace(/[\s\-()]/g, "");
  if (!digitsAndPlus) return "";
  return digitsAndPlus.startsWith("+") ? digitsAndPlus : `+${digitsAndPlus}`;
}

/**
 * Scrubs Bearer/Meta tokens, hex keys, PostgreSQL/Redis URLs with credentials,
 * and full phone numbers from free-form text before logging or error reporting.
 */
export function maskSensitiveText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]+\b/gi, "Bearer [REDACTED]")
    .replace(/\b(?:postgres(?:ql)?|rediss?):\/\/[^\s"'`]+/gi, "[REDACTED_URI]")
    .replace(/\bEAA[A-Za-z0-9_-]{8,}\b/g, (token) => maskToken(token))
    .replace(/\b[0-9a-f]{64}\b/gi, "[REDACTED_KEY]")
    .replace(/(?<![\w-])\+?\d{9,15}(?![\w-])/g, (phone) => maskPhone(phone));
}

export interface SanitizedErrorLog {
  name: string;
  message: string;
  code?: string | number;
}

/**
 * Extracts only safe, masked fields from an unknown error object for logging.
 */
export function sanitizeErrorForLog(err: unknown): SanitizedErrorLog {
  if (err instanceof Error) {
    const withCode = err as Error & { code?: string | number };
    return {
      name: err.name,
      message: maskSensitiveText(err.message),
      ...(withCode.code !== undefined ? { code: withCode.code } : {}),
    };
  }
  return {
    name: "UnknownError",
    message: maskSensitiveText(typeof err === "string" ? err : String(err)),
  };
}

const SECRET_KEY_RE =
  /^(?:authorization|cookie|set-cookie|x-hub-signature(?:-256)?|password|passwordplain|password_hash|current_password|new_password|temporarypassword|temppassword|accesstoken|refreshtoken|token|token_hash|access_token_enc|secret|vapid_private_key|smtp_password|smtppass|mailpass|p256dh|auth|sentry_dsn|database_url|database_migrate_url|redis_url|wa_access_token|wa_app_secret|wa_verify_token|wa_token_enc_key|jwt_secret)$/i;

const PHONE_KEY_RE =
  /^(?:phone|tophone|fromphone|customerphone|recipientphone|recipientid|recipient|mobile|wa_id)$/i;

const PII_TEXT_KEY_RE =
  /^(?:address|last_address|messagebody|message_body|rawbody|caption|body|text)$/i;

export interface ScrubOptions {
  scrubPiiTextKeys?: boolean;
}

/**
 * Recursively masks phone numbers, secret fields, and optional PII message/address fields
 * in plain objects before logging or sending events to Sentry.
 */
export function scrubSensitiveValue(
  value: unknown,
  options: ScrubOptions = {},
  seen = new WeakSet<object>(),
  depth = 0
): unknown {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return maskSensitiveText(value);
  }

  if (typeof value !== "object") {
    return value;
  }

  if (value instanceof Date || value instanceof RegExp || Buffer.isBuffer(value)) {
    return value instanceof Buffer ? "[Buffer]" : value;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => scrubSensitiveValue(item, options, seen, depth + 1));
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskSensitiveText(value.message),
    };
  }

  const out: Record<string, unknown> = {};
  for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }

    if (PHONE_KEY_RE.test(key)) {
      out[key] = typeof entryVal === "string" ? maskPhone(entryVal) : "[REDACTED]";
      continue;
    }

    if (options.scrubPiiTextKeys && PII_TEXT_KEY_RE.test(key)) {
      out[key] = "[REDACTED_PII]";
      continue;
    }

    out[key] = scrubSensitiveValue(entryVal, options, seen, depth + 1);
  }

  return out;
}
