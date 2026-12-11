import crypto from "crypto";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import { AppError } from "../utils/errors";
import {
  ALLOWED_PROOF_MIME_TYPES,
  normalizeProofMimeType,
} from "../bot/constants";
import type {
  GetPaymentProofInput,
  IStorageProvider,
  ReadPaymentProofResult,
  SavePaymentProofInput,
  StoredPaymentProof,
} from "./storageProvider";

const DEFAULT_STORAGE_DIR = path.resolve(__dirname, "../../storage/payment-proofs");

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

const EXT_TO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

function sanitizeTenantSegment(restaurantId: string): string {
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    throw AppError.forbidden("Invalid tenant restaurant ID for storage access");
  }
  return restaurantId;
}

export class LocalStorageProvider implements IStorageProvider {
  private readonly baseDir: string;

  constructor(baseDir: string = DEFAULT_STORAGE_DIR) {
    this.baseDir = path.resolve(baseDir);
  }

  async savePaymentProof(input: SavePaymentProofInput): Promise<StoredPaymentProof> {
    const tenantDirName = sanitizeTenantSegment(input.restaurantId);
    const normalizedMime = normalizeProofMimeType(input.mimeType);

    if (!ALLOWED_PROOF_MIME_TYPES.has(normalizedMime)) {
      throw AppError.badRequest(`Unsupported payment proof MIME type: ${normalizedMime || "unknown"}`);
    }

    const ext = MIME_TO_EXT[normalizedMime] ?? ".bin";
    const fileName = `${crypto.randomUUID()}${ext}`;
    const tenantDir = path.resolve(this.baseDir, tenantDirName);
    const fullPath = path.resolve(tenantDir, fileName);

    if (!fullPath.startsWith(tenantDir + path.sep)) {
      throw AppError.forbidden("Invalid storage path");
    }

    await fsPromises.mkdir(tenantDir, { recursive: true });
    await fsPromises.writeFile(fullPath, input.buffer);

    return {
      storageKey: `${tenantDirName}/${fileName}`,
      sizeBytes: input.buffer.byteLength,
      mimeType: normalizedMime === "image/jpg" ? "image/jpeg" : normalizedMime,
    };
  }

  async getPaymentProof(input: GetPaymentProofInput): Promise<ReadPaymentProofResult | null> {
    const tenantDirName = sanitizeTenantSegment(input.restaurantId);
    const rawKey = input.storageKey.replace(/\\/g, "/").replace(/^\/+/, "");

    // Support keys formatted as `<restaurant_id>/<file>` or `payment-proofs/<restaurant_id>/<file>`
    const normalizedKey = rawKey.startsWith("payment-proofs/")
      ? rawKey.slice("payment-proofs/".length)
      : rawKey;

    if (!normalizedKey.startsWith(`${tenantDirName}/`)) {
      return null;
    }

    const tenantDir = path.resolve(this.baseDir, tenantDirName);
    const fullPath = path.resolve(this.baseDir, normalizedKey);

    if (!fullPath.startsWith(tenantDir + path.sep)) {
      return null;
    }

    try {
      const stats = await fsPromises.stat(fullPath);
      if (!stats.isFile()) {
        return null;
      }

      const ext = path.extname(fullPath).toLowerCase();
      const contentType = EXT_TO_MIME[ext] ?? "application/octet-stream";

      return {
        stream: fs.createReadStream(fullPath),
        contentType,
        sizeBytes: stats.size,
      };
    } catch {
      return null;
    }
  }
}

export const storageProvider: IStorageProvider = new LocalStorageProvider();
