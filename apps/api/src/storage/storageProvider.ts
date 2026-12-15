import type { Readable } from "stream";

export interface SavePaymentProofInput {
  restaurantId: string;
  buffer: Buffer;
  mimeType: string;
}

export interface StoredPaymentProof {
  storageKey: string;
  sizeBytes: number;
  mimeType: string;
}

export interface GetPaymentProofInput {
  restaurantId: string;
  storageKey: string;
}

export interface ReadPaymentProofResult {
  stream: Readable;
  contentType: string;
  sizeBytes: number;
}

export interface IStorageProvider {
  savePaymentProof(input: SavePaymentProofInput): Promise<StoredPaymentProof>;
  getPaymentProof(input: GetPaymentProofInput): Promise<ReadPaymentProofResult | null>;
  deletePaymentProof(input: GetPaymentProofInput): Promise<boolean>;
}
