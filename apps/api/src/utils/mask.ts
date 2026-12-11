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
