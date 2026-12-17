/**
 * NOTE FOR OWNER: The data deletion instructions referenced by this page (in apps/web/messages/*.json)
 * are a plain-language template describing how the system works. Have them reviewed by a
 * qualified lawyer before launching publicly.
 */
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BRAND_NAME } from "@/config/brand";
import { LegalPageShell, type LegalSection } from "@/components/legal/legal-page-shell";
import { buildLegalMetadata, getLegalRuntimeConfig } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  return buildLegalMetadata("dataDeletion");
}

export default async function DataDeletionPage() {
  const t = await getTranslations("legal");
  const { supportEmail, paymentProofRetentionDays, lastUpdated } = getLegalRuntimeConfig();

  const sections: LegalSection[] = [
    {
      title: t("dataDeletion.sections.howTo.title"),
      items: [
        t("dataDeletion.sections.howTo.items.step1", { supportEmail }),
        t("dataDeletion.sections.howTo.items.step2"),
        t("dataDeletion.sections.howTo.items.step3"),
      ],
    },
    {
      title: t("dataDeletion.sections.whatIsDeleted.title"),
      items: [
        t("dataDeletion.sections.whatIsDeleted.items.profile"),
        t("dataDeletion.sections.whatIsDeleted.items.messages"),
        t("dataDeletion.sections.whatIsDeleted.items.proofs", {
          proofDays: paymentProofRetentionDays,
        }),
      ],
    },
    {
      title: t("dataDeletion.sections.exceptions.title"),
      body: t("dataDeletion.sections.exceptions.body"),
    },
    {
      title: t("dataDeletion.sections.contact.title"),
      body: t("dataDeletion.sections.contact.body", { supportEmail }),
    },
  ];

  return (
    <LegalPageShell
      activePage="dataDeletion"
      title={t("dataDeletion.title")}
      lastUpdatedLabel={t("lastUpdated", { date: lastUpdated })}
      intro={t("dataDeletion.intro", { brand: BRAND_NAME })}
      sections={sections}
    />
  );
}
