/**
 * NOTE FOR OWNER: The terms of service texts referenced by this page (in apps/web/messages/*.json)
 * are a plain-language template describing how the system works. Have them reviewed by a
 * qualified lawyer before launching publicly.
 */
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BRAND_NAME } from "@/config/brand";
import { LegalPageShell, type LegalSection } from "@/components/legal/legal-page-shell";
import { buildLegalMetadata, getLegalRuntimeConfig } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  return buildLegalMetadata("terms");
}

export default async function TermsOfServicePage() {
  const t = await getTranslations("legal");
  const { supportEmail, lastUpdated } = getLegalRuntimeConfig();

  const sections: LegalSection[] = [
    {
      title: t("terms.sections.service.title"),
      body: t("terms.sections.service.body", { brand: BRAND_NAME }),
    },
    {
      title: t("terms.sections.hotelResponsibility.title"),
      body: t("terms.sections.hotelResponsibility.body"),
    },
    {
      title: t("terms.sections.customerUse.title"),
      body: t("terms.sections.customerUse.body"),
    },
    {
      title: t("terms.sections.staffAccounts.title"),
      body: t("terms.sections.staffAccounts.body"),
    },
    {
      title: t("terms.sections.availability.title"),
      body: t("terms.sections.availability.body"),
    },
    {
      title: t("terms.sections.contact.title"),
      body: t("terms.sections.contact.body", { supportEmail }),
    },
  ];

  return (
    <LegalPageShell
      activePage="terms"
      title={t("terms.title")}
      lastUpdatedLabel={t("lastUpdated", { date: lastUpdated })}
      intro={t("terms.intro", { brand: BRAND_NAME })}
      sections={sections}
    />
  );
}
