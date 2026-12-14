import fs from "node:fs";
import path from "node:path";
import { OrderType, PaymentMethod } from "@prisma/client";
import type { SupportedLanguage } from "@app/shared";
import { env } from "../config/env";
import { renderDailySummaryEmail, renderNewOrderEmail } from "../email/templates";

const LANGUAGES: SupportedLanguage[] = ["en", "ar", "ur-Latn"];
const OUTPUT_DIR = path.resolve(process.cwd(), "storage", "email-previews");

function main(): void {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  for (const lang of LANGUAGES) {
    const newOrder = renderNewOrderEmail({
      language: lang,
      hotelName: "Grand Continental Hotel & Suites",
      currency: "PKR",
      orderId: "00000000-0000-4000-8000-000000000045",
      orderNumber: "45",
      customerName: lang === "ar" ? "علي رضا" : "Ali Raza",
      orderType: OrderType.delivery,
      paymentMethod: PaymentMethod.online,
      screenshotReceived: true,
      totalMinor: 180000,
      items: [
        { name: lang === "ar" ? "برياني دجاج" : "Chicken Dum Biryani", qty: 2 },
        { name: lang === "ar" ? "نان بالثوم" : "Garlic Naan", qty: 3 },
      ],
      appBaseUrl: env.APP_BASE_URL,
    });

    const newOrderFile = path.join(OUTPUT_DIR, `new-order-${lang}.html`);
    fs.writeFileSync(newOrderFile, newOrder.html, "utf-8");

    const dailySummary = renderDailySummaryEmail({
      language: lang,
      hotelName: "Grand Continental Hotel & Suites",
      currency: "PKR",
      dateKey: "2026-12-14",
      ordersCount: 28,
      totalSalesMinor: 4820000,
      averageOrderValueMinor: 172143,
      codCount: 18,
      codSalesMinor: 2950000,
      onlineCount: 10,
      onlineSalesMinor: 1870000,
      cancelledOrRejectedCount: 2,
      topItems: [
        { name: lang === "ar" ? "برياني دجاج" : "Chicken Dum Biryani", qty: 34 },
        { name: lang === "ar" ? "برجر زنجر" : "Zinger Burger", qty: 21 },
        { name: lang === "ar" ? "نان بالثوم" : "Garlic Naan", qty: 19 },
      ],
      appBaseUrl: env.APP_BASE_URL,
    });

    const summaryFile = path.join(OUTPUT_DIR, `daily-summary-${lang}.html`);
    fs.writeFileSync(summaryFile, dailySummary.html, "utf-8");
  }

  console.log(`Wrote 6 HTML email previews (en, ar, ur-Latn) to:\n  ${OUTPUT_DIR}`);
}

main();
