import crypto from "crypto";

/**
 * Compute Meta's X-Hub-Signature-256 header value for a raw payload buffer or string.
 */
export function signWhatsappPayload(rawBody: Buffer | string, appSecret: string): string {
  const hex = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return `sha256=${hex}`;
}

/**
 * Timing-safe verification of Meta's X-Hub-Signature-256 header against the raw request body.
 */
export function verifyWhatsappSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!Buffer.isBuffer(rawBody) || !signatureHeader || !appSecret) {
    return false;
  }

  const trimmedHeader = signatureHeader.trim();
  if (!trimmedHeader.startsWith("sha256=")) {
    return false;
  }

  const expected = Buffer.from(signWhatsappPayload(rawBody, appSecret), "utf8");
  const received = Buffer.from(trimmedHeader, "utf8");

  if (expected.length !== received.length) {
    return false;
  }

  return crypto.timingSafeEqual(expected, received);
}
