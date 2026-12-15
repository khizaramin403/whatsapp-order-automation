import crypto from "crypto";
import { env } from "../config/env";
import { runWithTenant } from "../config/tenantContext";
import {
  whatsappRepository,
  WhatsappRepository,
  RestaurantByPhoneResult,
} from "../repositories/whatsapp.repository";
import { botRepository, BotRepository } from "../repositories/bot.repository";
import * as whatsappQueue from "../queues/whatsapp.queue";
import { BOT_LIMITS } from "../bot/constants";
import { verifyWhatsappSignature } from "../whatsapp/signature";
import { parseWhatsappWebhookPayload } from "../whatsapp/webhook.parser";
import { AppError } from "../utils/errors";
import { logger } from "../utils/logger";
import { maskPhone } from "../utils/mask";

export interface WebhookProcessResult {
  processed: number;
  duplicates: number;
  ignoredUnknownHotel: number;
  statusesReceived: number;
  echoesProcessed: number;
}

export class WhatsappWebhookService {
  constructor(
    private readonly repository: WhatsappRepository = whatsappRepository,
    private readonly botRepo: BotRepository = botRepository
  ) {}

  verifySubscription(
    mode: string | undefined,
    verifyToken: string | undefined,
    challenge: string | undefined
  ): string {
    if (mode !== "subscribe" || !verifyToken || !challenge) {
      throw AppError.forbidden("Webhook verification failed");
    }

    const expected = Buffer.from(env.WA_VERIFY_TOKEN, "utf8");
    const received = Buffer.from(verifyToken, "utf8");

    if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
      throw AppError.forbidden("Webhook verification failed");
    }

    return challenge;
  }

  async handleWebhookEvent(
    rawBody: Buffer,
    signatureHeader: string | undefined
  ): Promise<WebhookProcessResult> {
    if (!verifyWhatsappSignature(rawBody, signatureHeader, env.WA_APP_SECRET)) {
      throw AppError.unauthenticated("Invalid webhook signature");
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw AppError.badRequest("Invalid JSON webhook payload");
    }

    const parsed = parseWhatsappWebhookPayload(payload);

    for (const statusItem of parsed.statuses) {
      logger.debug(
        {
          phoneNumberId: statusItem.phoneNumberId,
          waMessageId: statusItem.waMessageId,
          status: statusItem.status,
          recipient: maskPhone(statusItem.recipientId),
        },
        "WhatsApp message status update received"
      );
    }

    const hotelCache = new Map<string, RestaurantByPhoneResult | null>();
    let processed = 0;
    let duplicates = 0;
    let ignoredUnknownHotel = 0;

    for (const inbound of parsed.messages) {
      let whatsappConfig = hotelCache.get(inbound.phoneNumberId);
      if (whatsappConfig === undefined) {
        whatsappConfig = await this.repository.findRestaurantByPhoneNumberId(
          inbound.phoneNumberId
        );
        hotelCache.set(inbound.phoneNumberId, whatsappConfig);
      }

      if (!whatsappConfig || !whatsappConfig.restaurant.is_active) {
        logger.warn(
          {
            phoneNumberId: inbound.phoneNumberId,
            waMessageId: inbound.waMessageId,
            from: maskPhone(inbound.fromPhone),
          },
          "Received WhatsApp webhook for unknown or inactive phone_number_id"
        );
        ignoredUnknownHotel += 1;
        continue;
      }

      const restaurantId = whatsappConfig.restaurant_id;

      await runWithTenant(restaurantId, async () => {
        const customer = await this.repository.upsertCustomerByPhone(
          restaurantId,
          inbound.fromPhone,
          inbound.customerName,
          whatsappConfig.restaurant.default_language
        );

        const insertResult = await this.repository.createInboundMessageIfNotExists({
          restaurantId,
          customerId: customer.id,
          waMessageId: inbound.waMessageId,
          type: inbound.type,
          body: inbound.body,
        });

        if (!insertResult.created || !insertResult.message) {
          logger.debug(
            {
              restaurantId,
              waMessageId: inbound.waMessageId,
            },
            "Duplicate WhatsApp message ignored"
          );
          duplicates += 1;
          return;
        }

        await whatsappQueue.enqueueInboundMessage({
          restaurantId,
          customerId: customer.id,
          messageId: insertResult.message.id,
          waMessageId: inbound.waMessageId,
          phoneNumberId: inbound.phoneNumberId,
          messageType: inbound.type,
          body: inbound.body,
          receivedAt: insertResult.message.created_at.toISOString(),
        });

        processed += 1;
      });
    }

    let echoesProcessed = 0;

    for (const echo of parsed.echoes) {
      let whatsappConfig = hotelCache.get(echo.phoneNumberId);
      if (whatsappConfig === undefined) {
        whatsappConfig = await this.repository.findRestaurantByPhoneNumberId(echo.phoneNumberId);
        hotelCache.set(echo.phoneNumberId, whatsappConfig);
      }

      if (!whatsappConfig || !whatsappConfig.restaurant.is_active) {
        logger.warn(
          {
            phoneNumberId: echo.phoneNumberId,
            waMessageId: echo.waMessageId,
            to: maskPhone(echo.toPhone),
          },
          "Received WhatsApp echo for unknown or inactive phone_number_id"
        );
        ignoredUnknownHotel += 1;
        continue;
      }

      const restaurantId = whatsappConfig.restaurant_id;
      await runWithTenant(restaurantId, async () => {
        const customer = await this.repository.upsertCustomerForEcho(
          restaurantId,
          echo.toPhone,
          echo.customerName,
          whatsappConfig.restaurant.default_language
        );

        const insertResult = await this.repository.createEchoMessageIfNotExists({
          restaurantId,
          customerId: customer.id,
          waMessageId: echo.waMessageId,
          type: echo.type,
          body: echo.body,
        });

        if (!insertResult.created) {
          logger.debug(
            {
              restaurantId,
              waMessageId: echo.waMessageId,
            },
            "Duplicate WhatsApp echo ignored"
          );
          duplicates += 1;
          return;
        }

        const humanUntil = new Date(Date.now() + BOT_LIMITS.HUMAN_HANDOFF_DURATION_MS);
        await this.botRepo.setHumanTakeover(restaurantId, customer.id, humanUntil);

        logger.info(
          {
            restaurantId,
            customerId: customer.id,
            to: maskPhone(echo.toPhone),
            humanUntil: humanUntil.toISOString(),
          },
          "Coexistence echo received; conversation paused for human takeover"
        );

        echoesProcessed += 1;
      });
    }

    return {
      processed,
      duplicates,
      ignoredUnknownHotel,
      statusesReceived: parsed.statuses.length,
      echoesProcessed,
    };
  }
}

export const whatsappWebhookService = new WhatsappWebhookService();
