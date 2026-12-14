import { formatMoney, type SupportedLanguage } from "@app/shared";

export type PushEventType = "order.created" | "payment_proof.received";

export interface PushNotificationPayload {
  title: string;
  body: string;
  orderId: string;
  orderNumber: string;
  url: string;
  type: PushEventType;
}

const PUSH_TEMPLATES: Record<
  SupportedLanguage,
  {
    newOrderBody: (number: string, total: string) => string;
    paymentProofBody: (number: string, total: string) => string;
  }
> = {
  en: {
    newOrderBody: (number, total) => `New order #${number}, ${total}`,
    paymentProofBody: (number, total) =>
      `Payment screenshot received for order #${number}, ${total}`,
  },
  ar: {
    newOrderBody: (number, total) => `طلب جديد #${number}، ${total}`,
    paymentProofBody: (number, total) =>
      `تم استلام إيصال الدفع للطلب #${number}، ${total}`,
  },
  "ur-Latn": {
    newOrderBody: (number, total) => `Naya order #${number}, ${total}`,
    paymentProofBody: (number, total) =>
      `Order #${number} ka payment screenshot masool hua, ${total}`,
  },
};

export function normalizePushLanguage(language?: string | null): SupportedLanguage {
  if (language === "ar") return "ar";
  if (language === "ur-Latn" || language === "ur") return "ur-Latn";
  return "en";
}

/**
 * Builds a translated Web Push payload without customer phone or address.
 */
export function buildPushNotificationPayload(params: {
  type: PushEventType;
  language?: string | null;
  hotelName: string;
  currency: string;
  orderId: string;
  orderNumber: string;
  totalMinor: number;
}): PushNotificationPayload {
  const lang = normalizePushLanguage(params.language);
  const templates = PUSH_TEMPLATES[lang];
  const formattedTotal = formatMoney(params.totalMinor, params.currency);

  const body =
    params.type === "payment_proof.received"
      ? templates.paymentProofBody(params.orderNumber, formattedTotal)
      : templates.newOrderBody(params.orderNumber, formattedTotal);

  return {
    title: params.hotelName,
    body,
    orderId: params.orderId,
    orderNumber: params.orderNumber,
    url: `/orders?order=${encodeURIComponent(params.orderId)}`,
    type: params.type,
  };
}
