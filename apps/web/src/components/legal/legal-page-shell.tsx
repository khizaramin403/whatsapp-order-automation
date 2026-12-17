import * as React from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BRAND_NAME } from "@/config/brand";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import type { LegalPageKind } from "@/lib/legal";

export interface LegalSection {
  title: string;
  body?: string;
  items?: string[];
}

interface LegalPageShellProps {
  activePage: LegalPageKind;
  title: string;
  lastUpdatedLabel: string;
  intro: string;
  sections: LegalSection[];
}

export async function LegalPageShell({
  activePage,
  title,
  lastUpdatedLabel,
  intro,
  sections,
}: LegalPageShellProps) {
  const tLegal = await getTranslations("legal");
  const brandInitial = BRAND_NAME.trim().charAt(0).toUpperCase() || "Y";

  const navItems: Array<{ kind: LegalPageKind; href: string; label: string }> = [
    { kind: "privacy", href: "/privacy", label: tLegal("nav.privacy") },
    { kind: "terms", href: "/terms", label: tLegal("nav.terms") },
    { kind: "dataDeletion", href: "/data-deletion", label: tLegal("nav.dataDeletion") },
  ];

  return (
    <div className="min-h-screen bg-[#F7F7F7] text-[#10202D]">
      <header className="max-w-[720px] mx-auto px-4 sm:px-8 pt-6 pb-4 flex flex-wrap items-center justify-between gap-4">
        <Link
          href="/login"
          className="inline-flex items-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#10202D] focus-visible:ring-offset-2 rounded-[8px]"
        >
          <span className="h-9 w-9 rounded-[8px] bg-[#10202D] border border-[#22394B] flex items-center justify-center text-[#C7A667] font-brand font-semibold text-lg shrink-0 shadow-xs">
            {brandInitial}
          </span>
          <span className="font-brand font-semibold text-lg text-[#10202D] tracking-tight">
            {BRAND_NAME}
          </span>
        </Link>

        <LanguageSwitcher />
      </header>

      <main className="max-w-[720px] mx-auto px-4 sm:px-8 pb-12">
        <article className="bg-white border border-[#E2E5E9] rounded-[12px] p-6 sm:p-8 shadow-[var(--shadow-card)]">
          <header className="border-b border-[#E2E5E9] pb-5">
            <h1 className="text-2xl leading-8 font-semibold text-[#10202D] rtl:leading-[1.7]">
              {title}
            </h1>
            <p className="text-xs leading-4 text-[#5F6C79] mt-1.5">
              {lastUpdatedLabel}
            </p>
            <p className="text-sm leading-6 text-[#4A5865] mt-4 rtl:text-[15px] rtl:leading-[1.7]">
              {intro}
            </p>
          </header>

          <div className="mt-6 space-y-6">
            {sections.map((section) => (
              <section key={section.title} className="space-y-2">
                <h2 className="text-[18px] leading-7 font-semibold text-[#10202D] rtl:leading-[1.7]">
                  {section.title}
                </h2>
                {section.body && (
                  <p className="text-sm leading-6 text-[#4A5865] rtl:text-[15px] rtl:leading-[1.7]">
                    {section.body}
                  </p>
                )}
                {section.items && section.items.length > 0 && (
                  <ul className="list-disc ps-5 space-y-1.5 text-sm leading-6 text-[#4A5865] rtl:text-[15px] rtl:leading-[1.7]">
                    {section.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        </article>

        <footer className="mt-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#5F6C79]">
          <nav aria-label="Legal navigation" className="flex flex-wrap items-center gap-4">
            {navItems.map((item) => (
              <Link
                key={item.kind}
                href={item.href}
                aria-current={activePage === item.kind ? "page" : undefined}
                className={
                  activePage === item.kind
                    ? "font-semibold text-[#10202D] underline underline-offset-4"
                    : "text-[#7D6228] hover:underline underline-offset-4"
                }
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <Link
            href="/login"
            className="font-medium text-[#7D6228] hover:underline underline-offset-4"
          >
            {tLegal("backToLogin")}
          </Link>
        </footer>
      </main>
    </div>
  );
}
