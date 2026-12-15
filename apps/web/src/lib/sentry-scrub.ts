export function maskWebPhone(phone: string | null | undefined): string {
  if (!phone) return "[unknown]";
  const cleaned = phone.trim();
  if (cleaned.length <= 4) return "****";
  if (cleaned.length <= 8) {
    return `${cleaned.slice(0, 2)}****${cleaned.slice(-2)}`;
  }
  const prefixLen = cleaned.startsWith("+") ? 6 : 5;
  return `${cleaned.slice(0, prefixLen)}****${cleaned.slice(-3)}`;
}

export function scrubWebText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]+\b/gi, "Bearer [REDACTED]")
    .replace(/\bEAA[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_TOKEN]")
    .replace(/(?<![\w-])\+?\d{9,15}(?![\w-])/g, (phone) => maskWebPhone(phone));
}

const WEB_SECRET_KEY_RE =
  /^(?:authorization|cookie|set-cookie|password|current_password|new_password|accesstoken|refreshtoken|token|secret|p256dh|auth|dsn)$/i;

const WEB_PHONE_KEY_RE =
  /^(?:phone|tophone|fromphone|customerphone|recipient|mobile|wa_id)$/i;

const WEB_PII_TEXT_KEY_RE =
  /^(?:address|last_address|messagebody|message_body|body|text|caption)$/i;

function scrubWebValue(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") return scrubWebText(value);
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => scrubWebValue(item, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (WEB_SECRET_KEY_RE.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    if (WEB_PHONE_KEY_RE.test(key)) {
      out[key] = typeof entry === "string" ? maskWebPhone(entry) : "[REDACTED]";
      continue;
    }
    if (WEB_PII_TEXT_KEY_RE.test(key)) {
      out[key] = "[REDACTED_PII]";
      continue;
    }
    out[key] = scrubWebValue(entry, seen, depth + 1);
  }
  return out;
}

/**
 * beforeSend scrubber for @sentry/nextjs: removes customer phone numbers,
 * addresses, message texts, tokens, cookies, and user emails/IPs.
 */
export function scrubWebSentryEvent<T extends Record<string, unknown>>(event: T): T {
  const scrubbed: Record<string, unknown> = { ...event };

  if (typeof scrubbed.message === "string") {
    scrubbed.message = scrubWebText(scrubbed.message);
  }

  if (scrubbed.user && typeof scrubbed.user === "object") {
    const rawUser = scrubbed.user as Record<string, unknown>;
    scrubbed.user = rawUser.id !== undefined ? { id: String(rawUser.id) } : undefined;
  }

  if (scrubbed.request && typeof scrubbed.request === "object") {
    const reqObj = { ...(scrubbed.request as Record<string, unknown>) };
    delete reqObj.cookies;
    if (reqObj.headers && typeof reqObj.headers === "object") {
      reqObj.headers = scrubWebValue(reqObj.headers);
    }
    if (reqObj.data !== undefined) {
      reqObj.data = scrubWebValue(reqObj.data);
    }
    scrubbed.request = reqObj;
  }

  if (scrubbed.exception && typeof scrubbed.exception === "object") {
    const exc = scrubbed.exception as { values?: Array<Record<string, unknown>> };
    if (Array.isArray(exc.values)) {
      scrubbed.exception = {
        ...exc,
        values: exc.values.map((val) => ({
          ...val,
          ...(typeof val.value === "string" ? { value: scrubWebText(val.value) } : {}),
        })),
      };
    }
  }

  if (Array.isArray(scrubbed.breadcrumbs)) {
    scrubbed.breadcrumbs = scrubbed.breadcrumbs.map((crumb) => scrubWebValue(crumb));
  }

  if (scrubbed.extra && typeof scrubbed.extra === "object") {
    scrubbed.extra = scrubWebValue(scrubbed.extra);
  }

  return scrubbed as T;
}
