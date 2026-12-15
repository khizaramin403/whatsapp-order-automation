import { Role, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { AppError } from "../utils/errors";

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface OptedInPushRecipient {
  subscriptionId: string;
  endpoint: string;
  keys: PushSubscriptionKeys;
  failureCount?: number;
  userId: string;
  role: Role;
  language: string;
}

export interface HotelPushRecipientsResult {
  hotelName: string;
  currency: string;
  recipients: OptedInPushRecipient[];
}

function parseSubscriptionKeys(raw: Prisma.JsonValue | null): PushSubscriptionKeys | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.p256dh !== "string" || typeof obj.auth !== "string") {
    return null;
  }
  if (!obj.p256dh || !obj.auth) {
    return null;
  }
  return { p256dh: obj.p256dh, auth: obj.auth };
}

export class PushRepository {
  private assertRestaurantId(restaurantId: string): void {
    if (!restaurantId || typeof restaurantId !== "string" || restaurantId.trim() === "") {
      throw AppError.forbidden("Tenant restaurant ID is required for push operations");
    }
  }

  async upsertSubscription(params: {
    restaurantId: string;
    userId: string;
    endpoint: string;
    keys: PushSubscriptionKeys;
    pushEnabled?: boolean;
  }) {
    this.assertRestaurantId(params.restaurantId);

    return prisma.$transaction(async (tx) => {
      const subscription = await tx.pushSubscription.upsert({
        where: { endpoint: params.endpoint },
        create: {
          restaurant_id: params.restaurantId,
          user_id: params.userId,
          endpoint: params.endpoint,
          keys: params.keys as unknown as Prisma.InputJsonValue,
        },
        update: {
          restaurant_id: params.restaurantId,
          user_id: params.userId,
          keys: params.keys as unknown as Prisma.InputJsonValue,
          failure_count: 0,
          last_failed_at: null,
        },
        select: {
          id: true,
          restaurant_id: true,
          user_id: true,
        },
      });

      const shouldEnable = params.pushEnabled ?? true;
      await tx.notificationSetting.upsert({
        where: { user_id: params.userId },
        create: {
          restaurant_id: params.restaurantId,
          user_id: params.userId,
          push_enabled: shouldEnable,
        },
        update: {
          restaurant_id: params.restaurantId,
          push_enabled: shouldEnable,
        },
      });

      return subscription;
    });
  }

  async deleteSubscriptionByEndpoint(endpoint: string): Promise<void> {
    await prisma.pushSubscription.deleteMany({
      where: { endpoint },
    });
  }

  async recordDeliveryFailure(subscriptionId: string): Promise<void> {
    await prisma.pushSubscription.updateMany({
      where: { id: subscriptionId },
      data: {
        failure_count: { increment: 1 },
        last_failed_at: new Date(),
      },
    });
  }

  async recordDeliverySuccess(subscriptionId: string): Promise<void> {
    await prisma.pushSubscription.updateMany({
      where: { id: subscriptionId, failure_count: { gt: 0 } },
      data: {
        failure_count: 0,
        last_failed_at: null,
      },
    });
  }

  async findOptedInRecipientsForHotel(
    restaurantId: string
  ): Promise<HotelPushRecipientsResult | null> {
    this.assertRestaurantId(restaurantId);

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        name: true,
        currency: true,
        is_active: true,
        push_notifications: true,
      },
    });

    if (!restaurant || !restaurant.is_active) {
      return null;
    }

    const subscriptions = await prisma.pushSubscription.findMany({
      where: {
        restaurant_id: restaurantId,
        user: {
          restaurant_id: restaurantId,
          is_active: true,
          role: { in: [Role.owner, Role.manager] },
        },
      },
      select: {
        id: true,
        endpoint: true,
        keys: true,
        failure_count: true,
        user: {
          select: {
            id: true,
            role: true,
            language: true,
            notification_settings: {
              select: {
                push_enabled: true,
              },
            },
          },
        },
      },
    });

    const recipients: OptedInPushRecipient[] = [];

    for (const sub of subscriptions) {
      const parsedKeys = parseSubscriptionKeys(sub.keys);
      if (!parsedKeys) continue;

      const userPushEnabled = sub.user.notification_settings
        ? sub.user.notification_settings.push_enabled
        : sub.user.role === Role.owner
        ? restaurant.push_notifications
        : true;

      if (!userPushEnabled) {
        continue;
      }

      recipients.push({
        subscriptionId: sub.id,
        endpoint: sub.endpoint,
        keys: parsedKeys,
        failureCount: sub.failure_count,
        userId: sub.user.id,
        role: sub.user.role,
        language: sub.user.language,
      });
    }

    return {
      hotelName: restaurant.name,
      currency: restaurant.currency,
      recipients,
    };
  }
}

export const pushRepository = new PushRepository();
