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
 * Scrubs Bearer/Meta tokens, hex keys, and full phone numbers from free-form text
 * before writing errors or failure reasons to logs or inspectable queues.
 */
export function maskSensitiveText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]+\b/gi, "Bearer [REDACTED]")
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
