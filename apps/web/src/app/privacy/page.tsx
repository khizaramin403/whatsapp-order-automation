/**
 * NOTE FOR OWNER: The privacy policy texts referenced by this page (in apps/web/messages/*.json)
 * are a plain-language template describing how the system works. Have them reviewed by a
 * qualified lawyer before launching publicly.
 */
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BRAND_NAME } from "@/config/brand";
import { LegalPageShell, type LegalSection } from "@/components/legal/legal-page-shell";
import { buildLegalMetadata, getLegalRuntimeConfig } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  return buildLegalMetadata("privacy");
}

export default async function PrivacyPolicyPage() {
  const t = await getTranslations("legal");
  const {
    supportEmail,
    paymentProofRetentionDays,
    messageRetentionDays,
    lastUpdated,
  } = getLegalRuntimeConfig();

  const sections: LegalSection[] = [
    {
      title: t("privacy.sections.role.title"),
      body: t("privacy.sections.role.body", { brand: BRAND_NAME }),
    },
    {
      title: t("privacy.sections.collected.title"),
      items: [
        t("privacy.sections.collected.items.customer"),
        t("privacy.sections.collected.items.order"),
        t("privacy.sections.collected.items.address"),
        t("privacy.sections.collected.items.payment"),
        t("privacy.sections.collected.items.staff"),
      ],
    },
    {
      title: t("privacy.sections.retention.title"),
      body: t("privacy.sections.retention.body", {
        proofDays: paymentProofRetentionDays,
        messageDays: messageRetentionDays,
      }),
    },
    {
      title: t("privacy.sections.sharing.title"),
      body: t("privacy.sections.sharing.body"),
    },
    {
      title: t("privacy.sections.security.title"),
      body: t("privacy.sections.security.body"),
    },
    {
      title: t("privacy.sections.deletion.title"),
      body: t("privacy.sections.deletion.body", { supportEmail }),
    },
  ];

  return (
    <LegalPageShell
      activePage="privacy"
      title={t("privacy.title")}
      lastUpdatedLabel={t("lastUpdated", { date: lastUpdated })}
      intro={t("privacy.intro", { brand: BRAND_NAME })}
      sections={sections}
    />
  );
}
