import * as webpush from "web-push";
import { env } from "../config/env";

export interface PushSubscriptionTarget {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface IPushClient {
  isConfigured(): boolean;
  sendNotification(target: PushSubscriptionTarget, payloadJson: string): Promise<void>;
}

export class WebPushClient implements IPushClient {
  private configured = false;

  private ensureConfigured(): boolean {
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
      return false;
    }

    if (!this.configured) {
      webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
      this.configured = true;
    }
    return true;
  }

  isConfigured(): boolean {
    return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  }

  async sendNotification(target: PushSubscriptionTarget, payloadJson: string): Promise<void> {
    if (!this.ensureConfigured()) {
      throw new Error("Web Push VAPID keys are not configured");
    }

    await webpush.sendNotification(
      {
        endpoint: target.endpoint,
        keys: target.keys,
      },
      payloadJson
    );
  }
}

export const webPushClient = new WebPushClient();
