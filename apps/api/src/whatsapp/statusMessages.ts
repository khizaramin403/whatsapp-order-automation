import { OrderStatus, OrderType, PaymentStatus } from "@prisma/client";
import { t, type BotTranslationKey } from "../bot/i18n";

export function getOrderStatusMessageKey(
  status: OrderStatus,
  orderType: OrderType
): BotTranslationKey | null {
  switch (status) {
    case OrderStatus.ACCEPTED:
      return "order.statusAccepted";
    case OrderStatus.PREPARING:
      return "order.statusPreparing";
    case OrderStatus.READY:
      return orderType === OrderType.dine_in ? "order.statusReadyDineIn" : null;
    case OrderStatus.OUT_FOR_DELIVERY:
      return "order.statusOutForDelivery";
    case OrderStatus.DELIVERED:
      return "order.statusDelivered";
    case OrderStatus.REJECTED:
      return "order.statusRejected";
    case OrderStatus.CANCELLED:
      return "order.statusCancelled";
    default:
      return null;
  }
}

export function getPaymentStatusMessageKey(
  paymentStatus: PaymentStatus
): BotTranslationKey | null {
  if (paymentStatus === PaymentStatus.verified) {
    return "payment.statusVerified";
  }
  if (paymentStatus === PaymentStatus.not_received) {
    return "payment.statusNotReceived";
  }
  return null;
}

export function buildCustomerOrderStatusMessage(params: {
  language?: string | null;
  status: OrderStatus;
  orderType: OrderType;
  orderNumber: string;
  hotelName: string;
}): string | null {
  const key = getOrderStatusMessageKey(params.status, params.orderType);
  if (!key) return null;

  return t(params.language, key, {
    orderNumber: params.orderNumber,
    hotelName: params.hotelName,
  });
}

export function buildCustomerPaymentStatusMessage(params: {
  language?: string | null;
  paymentStatus: PaymentStatus;
  orderNumber: string;
  hotelName: string;
}): string | null {
  const key = getPaymentStatusMessageKey(params.paymentStatus);
  if (!key) return null;

  return t(params.language, key, {
    orderNumber: params.orderNumber,
    hotelName: params.hotelName,
  });
}
