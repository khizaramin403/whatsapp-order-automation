import { pushRepository, PushRepository, PushSubscriptionKeys } from "../repositories/push.repository";
import { AppError } from "../utils/errors";
import type { AccessTokenPayload } from "./auth.service";

export interface SubscribePushInput {
  endpoint: string;
  keys: PushSubscriptionKeys;
  push_enabled?: boolean;
}

export class PushService {
  constructor(private readonly pushRepo: PushRepository = pushRepository) {}

  async subscribe(user: AccessTokenPayload, input: SubscribePushInput) {
    if (!user.restaurantId) {
      throw AppError.forbidden("No restaurant associated with this user account");
    }

    const saved = await this.pushRepo.upsertSubscription({
      restaurantId: user.restaurantId,
      userId: user.userId,
      endpoint: input.endpoint,
      keys: input.keys,
      pushEnabled: input.push_enabled,
    });

    return {
      id: saved.id,
      subscribed: true,
    };
  }
}

export const pushService = new PushService();
