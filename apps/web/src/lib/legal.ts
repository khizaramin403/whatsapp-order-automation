import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BRAND_NAME } from "@/config/brand";

export type LegalPageKind = "privacy" | "terms" | "dataDeletion";

export interface LegalRuntimeConfig {
  supportEmail: string;
  allowIndexing: boolean;
  paymentProofRetentionDays: number;
  messageRetentionDays: number;
  lastUpdated: string;
}

export function getLegalRuntimeConfig(): LegalRuntimeConfig {
  const supportEmail = process.env.SUPPORT_EMAIL?.trim() || "support@example.com";
  const allowIndexing = process.env.ALLOW_SEARCH_INDEXING === "true";

  const parsedProofDays = Number.parseInt(
    process.env.PAYMENT_PROOF_RETENTION_DAYS || "180",
    10
  );
  const paymentProofRetentionDays =
    Number.isInteger(parsedProofDays) && parsedProofDays > 0 ? parsedProofDays : 180;

  const parsedMessageDays = Number.parseInt(
    process.env.EVENT_RECORD_RETENTION_DAYS || "90",
    10
  );
  const messageRetentionDays =
    Number.isInteger(parsedMessageDays) && parsedMessageDays > 0 ? parsedMessageDays : 90;

  return {
    supportEmail,
    allowIndexing,
    paymentProofRetentionDays,
    messageRetentionDays,
    lastUpdated: "2026-12-17",
  };
}

export async function buildLegalMetadata(kind: LegalPageKind): Promise<Metadata> {
  const t = await getTranslations("legal");
  const { allowIndexing } = getLegalRuntimeConfig();

  return {
    title: t(`${kind}.metaTitle`, { brand: BRAND_NAME }),
    description: t(`${kind}.metaDescription`, { brand: BRAND_NAME }),
    robots: allowIndexing
      ? { index: true, follow: true }
      : { index: false, follow: false },
  };
}
