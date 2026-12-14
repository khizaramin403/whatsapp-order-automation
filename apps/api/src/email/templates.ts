import { OrderType, PaymentMethod } from "@prisma/client";
import { formatMoney } from "@app/shared";
import {
  EMAIL_CATALOGS,
  formatEmailTemplate,
  normalizeEmailLanguage,
} from "./i18n";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface NewOrderEmailData {
  language?: string | null;
  hotelName: string;
  currency: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  orderType: OrderType;
  paymentMethod: PaymentMethod;
  screenshotReceived: boolean;
  totalMinor: number;
  items: Array<{ name: string; qty: number }>;
  appBaseUrl: string;
}

export interface DailySummaryEmailData {
  language?: string | null;
  hotelName: string;
  currency: string;
  dateKey: string;
  ordersCount: number;
  totalSalesMinor: number;
  averageOrderValueMinor: number;
  codCount: number;
  codSalesMinor: number;
  onlineCount: number;
  onlineSalesMinor: number;
  cancelledOrRejectedCount: number;
  topItems: Array<{ name: string; qty: number }>;
  appBaseUrl: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildOrderUrl(appBaseUrl: string, orderId: string): string {
  const base = appBaseUrl.replace(/\/$/, "");
  return `${base}/orders?order=${encodeURIComponent(orderId)}`;
}

function wrapEmailLayout(params: {
  lang: string;
  dir: "ltr" | "rtl";
  hotelName: string;
  heading: string;
  subtitle: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  footerNote: string;
}): string {
  const align = params.dir === "rtl" ? "right" : "left";

  return `<!DOCTYPE html>
<html lang="${escapeHtml(params.lang)}" dir="${params.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F7F7F7;color:#10202D;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F7F7;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" dir="${params.dir}" style="max-width:560px;background-color:#FFFFFF;border:1px solid #E2E5E9;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background-color:#10202D;padding:20px 24px;text-align:${align};">
              <div style="font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#C7A667;">
                ${escapeHtml(params.hotelName)}
              </div>
              <h1 style="margin:6px 0 0 0;font-size:20px;line-height:28px;font-weight:600;color:#F7F7F7;">
                ${escapeHtml(params.heading)}
              </h1>
              <p style="margin:4px 0 0 0;font-size:13px;line-height:18px;color:#A9B4BE;">
                ${escapeHtml(params.subtitle)}
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;text-align:${align};color:#10202D;font-size:14px;line-height:20px;">
              ${params.bodyHtml}
              <div style="margin-top:24px;">
                <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background-color:#C7A667;color:#10202D;font-size:14px;font-weight:600;text-decoration:none;padding:11px 20px;border-radius:8px;">
                  ${escapeHtml(params.ctaLabel)}
                </a>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 24px;background-color:#F7F7F7;border-top:1px solid #E2E5E9;text-align:${align};font-size:12px;line-height:16px;color:#5F6C79;">
              ${escapeHtml(params.footerNote)}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderNewOrderEmail(data: NewOrderEmailData): RenderedEmail {
  const lang = normalizeEmailLanguage(data.language);
  const catalog = EMAIL_CATALOGS[lang].newOrder;
  const dir: "ltr" | "rtl" = lang === "ar" ? "rtl" : "ltr";
  const align = dir === "rtl" ? "right" : "left";
  const oppositeAlign = dir === "rtl" ? "left" : "right";

  const subject = formatEmailTemplate(catalog.subject, { number: data.orderNumber });
  const orderUrl = buildOrderUrl(data.appBaseUrl, data.orderId);
  const totalFormatted = formatMoney(data.totalMinor, data.currency);
  const orderTypeLabel = catalog.orderTypes[data.orderType] ?? data.orderType;

  const paymentLabel =
    data.paymentMethod === PaymentMethod.online
      ? `${catalog.paymentMethods.online} (${
          data.screenshotReceived
            ? catalog.screenshotStatus.received
            : catalog.screenshotStatus.notReceived
        })`
      : catalog.paymentMethods.cod;

  const itemRowsHtml = data.items
    .map(
      (item) => `
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid #E2E5E9;text-align:${align};color:#10202D;font-size:14px;">
          ${escapeHtml(String(item.qty))}x ${escapeHtml(item.name)}
        </td>
      </tr>`
    )
    .join("");

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F7F7;border:1px solid #E2E5E9;border-radius:8px;padding:12px 16px;">
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.orderNumberLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;font-weight:600;text-align:${oppositeAlign};">#${escapeHtml(data.orderNumber)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.customerLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;font-weight:600;text-align:${oppositeAlign};">${escapeHtml(data.customerName)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.orderTypeLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;text-align:${oppositeAlign};">${escapeHtml(orderTypeLabel)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.paymentLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;text-align:${oppositeAlign};">${escapeHtml(paymentLabel)}</td>
      </tr>
    </table>

    <div style="margin-top:18px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#5F6C79;">
      ${escapeHtml(catalog.itemsHeading)}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:6px;">
      ${itemRowsHtml}
      <tr>
        <td style="padding:12px 0 0 0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="font-size:15px;font-weight:600;color:#10202D;text-align:${align};">${escapeHtml(catalog.totalLabel)}</td>
              <td style="font-size:16px;font-weight:600;color:#10202D;text-align:${oppositeAlign};">${escapeHtml(totalFormatted)}</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;

  const html = wrapEmailLayout({
    lang,
    dir,
    hotelName: data.hotelName,
    heading: catalog.heading,
    subtitle: catalog.subtitle,
    bodyHtml,
    ctaLabel: catalog.viewOrderButton,
    ctaUrl: orderUrl,
    footerNote: catalog.footerNote,
  });

  const textItems = data.items.map((item) => `- ${item.qty}x ${item.name}`).join("\n");
  const text = [
    `${data.hotelName} — ${catalog.heading}`,
    `${catalog.orderNumberLabel}: #${data.orderNumber}`,
    `${catalog.customerLabel}: ${data.customerName}`,
    `${catalog.orderTypeLabel}: ${orderTypeLabel}`,
    `${catalog.paymentLabel}: ${paymentLabel}`,
    "",
    `${catalog.itemsHeading}:`,
    textItems,
    "",
    `${catalog.totalLabel}: ${totalFormatted}`,
    "",
    `${catalog.viewOrderButton}: ${orderUrl}`,
  ].join("\n");

  return { subject, html, text };
}

export function renderDailySummaryEmail(data: DailySummaryEmailData): RenderedEmail {
  const lang = normalizeEmailLanguage(data.language);
  const catalog = EMAIL_CATALOGS[lang].dailySummary;
  const dir: "ltr" | "rtl" = lang === "ar" ? "rtl" : "ltr";
  const align = dir === "rtl" ? "right" : "left";
  const oppositeAlign = dir === "rtl" ? "left" : "right";

  const subject = formatEmailTemplate(catalog.subject, { date: data.dateKey });
  const subtitle = formatEmailTemplate(catalog.subtitle, { hotel: data.hotelName });
  const dashboardUrl = `${data.appBaseUrl.replace(/\/$/, "")}/analytics`;

  const totalSales = formatMoney(data.totalSalesMinor, data.currency);
  const avgOrder = formatMoney(data.averageOrderValueMinor, data.currency);
  const codSales = formatMoney(data.codSalesMinor, data.currency);
  const onlineSales = formatMoney(data.onlineSalesMinor, data.currency);

  const topItemsHtml =
    data.topItems.length === 0
      ? `<tr><td style="padding:8px 0;color:#5F6C79;font-size:13px;">${escapeHtml(catalog.noTopItems)}</td></tr>`
      : data.topItems
          .slice(0, 3)
          .map(
            (item, idx) => `
            <tr>
              <td style="padding:8px 0;border-bottom:1px solid #E2E5E9;color:#10202D;font-size:14px;text-align:${align};">
                ${idx + 1}. ${escapeHtml(item.name)}
              </td>
              <td style="padding:8px 0;border-bottom:1px solid #E2E5E9;color:#4A5865;font-size:13px;font-weight:600;text-align:${oppositeAlign};">
                ${escapeHtml(String(item.qty))} ${escapeHtml(catalog.soldQtySuffix)}
              </td>
            </tr>`
          )
          .join("");

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F7F7;border:1px solid #E2E5E9;border-radius:8px;padding:12px 16px;">
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.dateLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;font-weight:600;text-align:${oppositeAlign};">${escapeHtml(data.dateKey)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.ordersCountLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;font-weight:600;text-align:${oppositeAlign};">${escapeHtml(String(data.ordersCount))}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.totalSalesLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:14px;font-weight:600;text-align:${oppositeAlign};">${escapeHtml(totalSales)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.averageOrderLabel)}</td>
        <td style="padding:4px 0;color:#10202D;font-size:13px;font-weight:600;text-align:${oppositeAlign};">${escapeHtml(avgOrder)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#5F6C79;font-size:13px;text-align:${align};">${escapeHtml(catalog.cancelledRejectedLabel)}</td>
        <td style="padding:4px 0;color:#8E2A22;font-size:13px;font-weight:600;text-align:${oppositeAlign};">${escapeHtml(String(data.cancelledOrRejectedCount))}</td>
      </tr>
    </table>

    <div style="margin-top:18px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#5F6C79;">
      ${escapeHtml(catalog.paymentSplitHeading)}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:6px;">
      <tr>
        <td style="padding:6px 0;border-bottom:1px solid #E2E5E9;font-size:13px;color:#10202D;text-align:${align};">${escapeHtml(catalog.codLabel)} (${escapeHtml(String(data.codCount))})</td>
        <td style="padding:6px 0;border-bottom:1px solid #E2E5E9;font-size:13px;font-weight:600;color:#10202D;text-align:${oppositeAlign};">${escapeHtml(codSales)}</td>
      </tr>
      <tr>
        <td style="padding:6px 0;border-bottom:1px solid #E2E5E9;font-size:13px;color:#10202D;text-align:${align};">${escapeHtml(catalog.onlineLabel)} (${escapeHtml(String(data.onlineCount))})</td>
        <td style="padding:6px 0;border-bottom:1px solid #E2E5E9;font-size:13px;font-weight:600;color:#10202D;text-align:${oppositeAlign};">${escapeHtml(onlineSales)}</td>
      </tr>
    </table>

    <div style="margin-top:18px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:#5F6C79;">
      ${escapeHtml(catalog.topItemsHeading)}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:6px;">
      ${topItemsHtml}
    </table>`;

  const html = wrapEmailLayout({
    lang,
    dir,
    hotelName: data.hotelName,
    heading: catalog.heading,
    subtitle,
    bodyHtml,
    ctaLabel: catalog.viewDashboardButton,
    ctaUrl: dashboardUrl,
    footerNote: catalog.footerNote,
  });

  const topItemsText =
    data.topItems.length === 0
      ? `- ${catalog.noTopItems}`
      : data.topItems
          .slice(0, 3)
          .map((item, idx) => `${idx + 1}. ${item.name} (${item.qty} ${catalog.soldQtySuffix})`)
          .join("\n");

  const text = [
    `${data.hotelName} — ${catalog.heading}`,
    `${catalog.dateLabel}: ${data.dateKey}`,
    `${catalog.ordersCountLabel}: ${data.ordersCount}`,
    `${catalog.totalSalesLabel}: ${totalSales}`,
    `${catalog.averageOrderLabel}: ${avgOrder}`,
    `${catalog.cancelledRejectedLabel}: ${data.cancelledOrRejectedCount}`,
    "",
    `${catalog.paymentSplitHeading}:`,
    `- ${catalog.codLabel} (${data.codCount}): ${codSales}`,
    `- ${catalog.onlineLabel} (${data.onlineCount}): ${onlineSales}`,
    "",
    `${catalog.topItemsHeading}:`,
    topItemsText,
    "",
    `${catalog.viewDashboardButton}: ${dashboardUrl}`,
  ].join("\n");

  return { subject, html, text };
}

export function renderTestEmail(params: {
  language?: string | null;
  hotelName: string;
  appBaseUrl: string;
}): RenderedEmail {
  const lang = normalizeEmailLanguage(params.language);
  const catalog = EMAIL_CATALOGS[lang].testEmail;
  const dir: "ltr" | "rtl" = lang === "ar" ? "rtl" : "ltr";
  const dashboardUrl = `${params.appBaseUrl.replace(/\/$/, "")}/orders`;

  const subject = formatEmailTemplate(catalog.subject, { hotel: params.hotelName });
  const bodyHtml = `<p style="margin:0;color:#10202D;font-size:14px;line-height:22px;">${escapeHtml(catalog.body)}</p>`;

  const html = wrapEmailLayout({
    lang,
    dir,
    hotelName: params.hotelName,
    heading: catalog.heading,
    subtitle: params.hotelName,
    bodyHtml,
    ctaLabel: catalog.button,
    ctaUrl: dashboardUrl,
    footerNote: catalog.footerNote,
  });

  const text = `${params.hotelName} — ${catalog.heading}\n\n${catalog.body}\n\n${catalog.button}: ${dashboardUrl}`;
  return { subject, html, text };
}
