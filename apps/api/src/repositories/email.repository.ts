import { OrderStatus, PaymentMethod, Role } from "@prisma/client";
import { prisma, systemPrisma } from "../config/prisma";
import { getUtcRangeForLocalDate } from "../email/timezoneDate";
import { AppError } from "../utils/errors";

export interface OwnerEmailRecipient {
  userId: string;
  email: string;
  language: string;
  emailOnNewOrder: boolean;
  dailySummary: boolean;
}

export interface NewOrderEmailContext {
  restaurant: {
    id: string;
    name: string;
    currency: string;
    timezone: string;
    defaultLanguage: string;
    emailNotifications: boolean;
    notificationEmail: string | null;
  };
  owner: OwnerEmailRecipient;
  order: {
    id: string;
    number: string;
    type: "delivery" | "dine_in" | "pickup";
    paymentMethod: PaymentMethod;
    total: number;
    customerName: string;
    screenshotReceived: boolean;
    items: Array<{ name: string; qty: number }>;
  };
}

export interface DailySummaryEmailContext {
  restaurant: {
    id: string;
    name: string;
    currency: string;
    timezone: string;
    defaultLanguage: string;
    dailySummaryEmail: boolean;
    notificationEmail: string | null;
  };
  owner: OwnerEmailRecipient;
  totalOrdersAll: number;
  ordersCount: number;
  totalSalesMinor: number;
  averageOrderValueMinor: number;
  codCount: number;
  codSalesMinor: number;
  onlineCount: number;
  onlineSalesMinor: number;
  cancelledOrRejectedCount: number;
  topItems: Array<{ name: string; qty: number }>;
}

export class EmailRepository {
  private assertRestaurantId(restaurantId: string): void {
    if (!restaurantId || typeof restaurantId !== "string" || restaurantId.trim() === "") {
      throw AppError.forbidden("Tenant restaurant ID is required for email repository operations");
    }
  }

  private async findOwnerRecipient(restaurantId: string): Promise<OwnerEmailRecipient | null> {
    const owner = await prisma.user.findFirst({
      where: {
        restaurant_id: restaurantId,
        role: Role.owner,
        is_active: true,
      },
      orderBy: { created_at: "asc" },
      select: {
        id: true,
        email: true,
        language: true,
        notification_settings: {
          select: {
            email_on_new_order: true,
            daily_summary: true,
          },
        },
      },
    });

    if (!owner) return null;

    return {
      userId: owner.id,
      email: owner.email,
      language: owner.language,
      emailOnNewOrder: owner.notification_settings?.email_on_new_order ?? true,
      dailySummary: owner.notification_settings?.daily_summary ?? true,
    };
  }

  async isNewOrderEmailEnabled(restaurantId: string): Promise<boolean> {
    this.assertRestaurantId(restaurantId);

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        is_active: true,
        email_notifications: true,
      },
    });
    if (!restaurant || !restaurant.is_active || !restaurant.email_notifications) {
      return false;
    }

    const owner = await this.findOwnerRecipient(restaurantId);
    if (!owner) return false;

    return owner.emailOnNewOrder;
  }

  async getNewOrderEmailContext(
    restaurantId: string,
    orderId: string
  ): Promise<NewOrderEmailContext | null> {
    this.assertRestaurantId(restaurantId);

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        name: true,
        currency: true,
        timezone: true,
        default_language: true,
        is_active: true,
        email_notifications: true,
        notification_email: true,
      },
    });
    if (!restaurant || !restaurant.is_active) {
      return null;
    }

    const owner = await this.findOwnerRecipient(restaurantId);
    if (!owner) {
      return null;
    }

    // Select only non-PII fields for email (never select customer phone or order address)
    const order = await prisma.order.findFirst({
      where: { id: orderId, restaurant_id: restaurantId },
      select: {
        id: true,
        number: true,
        type: true,
        payment_method: true,
        total: true,
        customer: {
          select: {
            name: true,
          },
        },
        items: {
          select: {
            name_snapshot: true,
            qty: true,
          },
        },
        payment_proofs: {
          select: {
            id: true,
          },
        },
      },
    });

    if (!order) {
      return null;
    }

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        currency: restaurant.currency,
        timezone: restaurant.timezone,
        defaultLanguage: restaurant.default_language,
        emailNotifications: restaurant.email_notifications,
        notificationEmail: restaurant.notification_email,
      },
      owner,
      order: {
        id: order.id,
        number: order.number,
        type: order.type,
        paymentMethod: order.payment_method,
        total: order.total,
        customerName: order.customer.name,
        screenshotReceived: order.payment_proofs.length > 0,
        items: order.items.map((item) => ({
          name: item.name_snapshot,
          qty: item.qty,
        })),
      },
    };
  }

  async getDailySummaryContext(
    restaurantId: string,
    dateKey: string
  ): Promise<DailySummaryEmailContext | null> {
    this.assertRestaurantId(restaurantId);

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        name: true,
        currency: true,
        timezone: true,
        default_language: true,
        is_active: true,
        daily_summary_email: true,
        notification_email: true,
      },
    });

    if (!restaurant || !restaurant.is_active) {
      return null;
    }

    const owner = await this.findOwnerRecipient(restaurantId);
    if (!owner) {
      return null;
    }

    const { start, end } = getUtcRangeForLocalDate(dateKey, restaurant.timezone);

    const orders = await prisma.order.findMany({
      where: {
        restaurant_id: restaurantId,
        created_at: {
          gte: start,
          lte: end,
        },
      },
      select: {
        status: true,
        payment_method: true,
        total: true,
        items: {
          select: {
            name_snapshot: true,
            qty: true,
          },
        },
      },
    });

    let ordersCount = 0;
    let totalSalesMinor = 0;
    let codCount = 0;
    let codSalesMinor = 0;
    let onlineCount = 0;
    let onlineSalesMinor = 0;
    let cancelledOrRejectedCount = 0;
    const itemQtyMap = new Map<string, number>();

    for (const order of orders) {
      if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REJECTED) {
        cancelledOrRejectedCount += 1;
        continue;
      }

      ordersCount += 1;
      totalSalesMinor += order.total;

      if (order.payment_method === PaymentMethod.cod) {
        codCount += 1;
        codSalesMinor += order.total;
      } else {
        onlineCount += 1;
        onlineSalesMinor += order.total;
      }

      for (const item of order.items) {
        itemQtyMap.set(item.name_snapshot, (itemQtyMap.get(item.name_snapshot) ?? 0) + item.qty);
      }
    }

    const topItems = Array.from(itemQtyMap.entries())
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 3);

    const averageOrderValueMinor =
      ordersCount > 0 ? Math.round(totalSalesMinor / ordersCount) : 0;

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        currency: restaurant.currency,
        timezone: restaurant.timezone,
        defaultLanguage: restaurant.default_language,
        dailySummaryEmail: restaurant.daily_summary_email,
        notificationEmail: restaurant.notification_email,
      },
      owner,
      totalOrdersAll: orders.length,
      ordersCount,
      totalSalesMinor,
      averageOrderValueMinor,
      codCount,
      codSalesMinor,
      onlineCount,
      onlineSalesMinor,
      cancelledOrRejectedCount,
      topItems,
    };
  }

  async findActiveHotelsForDailySummary(): Promise<
    Array<{ id: string; timezone: string; daily_summary_email: boolean }>
  > {
    return systemPrisma.restaurant.findMany({
      where: { is_active: true },
      select: {
        id: true,
        timezone: true,
        daily_summary_email: true,
      },
    });
  }
}

export const emailRepository = new EmailRepository();
