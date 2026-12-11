import crypto from "crypto";
import { env } from "../config/env";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const VERSION_PREFIX = "enc:v1";

/**
 * Parse a 32-byte encryption key encoded as 64 hex chars or 32-byte base64.
 */
export function parseTokenEncryptionKey(rawKey: string = env.WA_TOKEN_ENC_KEY): Buffer {
  const trimmed = rawKey.trim();
  let keyBuffer: Buffer;

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, "hex");
  } else {
    keyBuffer = Buffer.from(trimmed, "base64");
  }

  if (keyBuffer.length !== 32) {
    throw new Error("WA_TOKEN_ENC_KEY must decode to exactly 32 bytes for AES-256-GCM");
  }

  return keyBuffer;
}

/**
 * Encrypt a plaintext WhatsApp access token using AES-256-GCM.
 */
export function encryptWhatsappToken(
  plaintextToken: string,
  rawKey: string = env.WA_TOKEN_ENC_KEY
): string {
  if (!plaintextToken || plaintextToken.trim().length === 0) {
    throw new Error("Cannot encrypt an empty WhatsApp access token");
  }

  const key = parseTokenEncryptionKey(rawKey);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintextToken, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${VERSION_PREFIX}:${iv.toString("base64url")}:${authTag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/**
 * Decrypt an AES-256-GCM encrypted WhatsApp access token.
 */
export function decryptWhatsappToken(
  encryptedToken: string,
  rawKey: string = env.WA_TOKEN_ENC_KEY
): string {
  if (!encryptedToken || !encryptedToken.startsWith(`${VERSION_PREFIX}:`)) {
    throw new Error("Invalid encrypted WhatsApp token format");
  }

  const parts = encryptedToken.split(":");
  if (parts.length !== 5) {
    throw new Error("Invalid encrypted WhatsApp token structure");
  }

  const [, , ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, "base64url");
  const authTag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(cipherB64, "base64url");

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error("Invalid encrypted WhatsApp token IV or auth tag length");
  }

  const key = parseTokenEncryptionKey(rawKey);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}
