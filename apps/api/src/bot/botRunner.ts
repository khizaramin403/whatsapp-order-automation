import type { Redis } from "ioredis";
import { formatMoney } from "@app/shared";
import { OrderType, PaymentMethod } from "@prisma/client";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import { redis } from "../config/redis";
import { BotRepository, botRepository } from "../repositories/bot.repository";
import { OrderRepository, orderRepository } from "../repositories/order.repository";
import {
  WhatsappRepository,
  whatsappRepository,
} from "../repositories/whatsapp.repository";
import type { WhatsappInboundJobData } from "../queues/whatsapp.queue";
import { enqueueOutboundMessage } from "../queues/whatsappOutbound.queue";
import { OrderService, orderService } from "../services/order.service";
import { eventPublisher, type IEventPublisher } from "../events/eventPublisher";
import { safeEnqueuePushNotification, type PushEnqueuer } from "../queues/push.queue";
import { storageProvider } from "../storage/localStorageProvider";
import type { IStorageProvider } from "../storage/storageProvider";
import { logger } from "../utils/logger";
import { maskSensitiveText } from "../utils/mask";
import type { IWhatsappClient } from "../whatsapp/client.interface";
import { metaWhatsappClient } from "../whatsapp/metaClient";
import { decryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { parseCart } from "./cartBuilder";
import {
  ALLOWED_PROOF_MIME_TYPES,
  BOT_LIMITS,
  normalizeProofMimeType,
} from "./constants";
import { normalizeBotLanguage, t } from "./i18n";
import { checkCustomerSpamLimit } from "./spamLimiter";
import { processBotTurn } from "./stateMachine";
import type {
  BotOutboundAction,
  BotStepResult,
  ConversationContext,
  InboundBotInput,
} from "./types";

export function parseInboundJobToBotInput(jobData: WhatsappInboundJobData): InboundBotInput {
  let interactive: InboundBotInput["interactive"] = null;
  let location: InboundBotInput["location"] = null;
  let media: InboundBotInput["media"] = null;
  let text: string | null = null;

  if (jobData.messageType === "text") {
    text = jobData.body;
  } else if (jobData.messageType === "interactive" && jobData.body) {
    try {
      const parsed = JSON.parse(jobData.body) as {
        kind?: unknown;
        id?: unknown;
        title?: unknown;
      };
      if (
        (parsed.kind === "button_reply" || parsed.kind === "list_reply") &&
        typeof parsed.id === "string"
      ) {
        interactive = {
          kind: parsed.kind,
          id: parsed.id,
          title: typeof parsed.title === "string" ? parsed.title : "",
        };
      }
    } catch {
      interactive = null;
    }
  } else if (jobData.messageType === "location" && jobData.body) {
    try {
      const parsed = JSON.parse(jobData.body) as {
        latitude?: unknown;
        longitude?: unknown;
        name?: unknown;
        address?: unknown;
      };
      if (typeof parsed.latitude === "number" && typeof parsed.longitude === "number") {
        location = {
          latitude: parsed.latitude,
          longitude: parsed.longitude,
          name: typeof parsed.name === "string" ? parsed.name : null,
          address: typeof parsed.address === "string" ? parsed.address : null,
        };
      }
    } catch {
      location = null;
    }
  } else if (
    (jobData.messageType === "image" || jobData.messageType === "document") &&
    jobData.body
  ) {
    try {
      const parsed = JSON.parse(jobData.body) as {
        id?: unknown;
        mimeType?: unknown;
        mime_type?: unknown;
        filename?: unknown;
      };
      if (typeof parsed.id === "string" && parsed.id.length > 0) {
        media = {
          id: parsed.id,
          mimeType:
            typeof parsed.mimeType === "string"
              ? parsed.mimeType
              : typeof parsed.mime_type === "string"
                ? parsed.mime_type
                : null,
          filename: typeof parsed.filename === "string" ? parsed.filename : null,
        };
      }
    } catch {
      media = null;
    }
  }

  return {
    waMessageId: jobData.waMessageId,
    type: jobData.messageType,
    text,
    interactive,
    location,
    media,
  };
}

export type BotActionDispatcher = (
  action: BotOutboundAction,
  context: {
    restaurantId: string;
    customerId: string;
    customerPhone: string;
    lastInboundAt: Date | null;
  }
) => Promise<void>;

async function defaultQueueDispatcher(
  action: BotOutboundAction,
  ctx: { restaurantId: string; customerId: string }
): Promise<void> {
  if (action.type === "send_text") {
    await enqueueOutboundMessage({
      kind: "text",
      restaurantId: ctx.restaurantId,
      customerId: ctx.customerId,
      body: action.body,
    });
    return;
  }

  if (action.type === "send_buttons") {
    await enqueueOutboundMessage({
      kind: "buttons",
      restaurantId: ctx.restaurantId,
      customerId: ctx.customerId,
      body: action.body,
      buttons: action.buttons,
      headerText: action.headerText,
      footerText: action.footerText,
    });
    return;
  }

  await enqueueOutboundMessage({
    kind: "list",
    restaurantId: ctx.restaurantId,
    customerId: ctx.customerId,
    body: action.body,
    buttonText: action.buttonText,
    sections: action.sections,
    headerText: action.headerText,
    footerText: action.footerText,
  });
}

/**
 * Helper to create a direct IWhatsappClient dispatcher (primarily for testing without Redis/BullMQ).
 */
export function createDirectClientDispatcher(
  client: IWhatsappClient,
  credentials: { phoneNumberId: string; accessToken: string }
): BotActionDispatcher {
  return async (action, ctx) => {
    if (action.type === "send_text") {
      await client.sendText({
        phoneNumberId: credentials.phoneNumberId,
        accessToken: credentials.accessToken,
        to: ctx.customerPhone,
        lastInboundAt: ctx.lastInboundAt,
        restaurantId: ctx.restaurantId,
        customerId: ctx.customerId,
        body: action.body,
      });
      return;
    }

    if (action.type === "send_buttons") {
      await client.sendButtons({
        phoneNumberId: credentials.phoneNumberId,
        accessToken: credentials.accessToken,
        to: ctx.customerPhone,
        lastInboundAt: ctx.lastInboundAt,
        restaurantId: ctx.restaurantId,
        customerId: ctx.customerId,
        body: action.body,
        buttons: action.buttons,
        headerText: action.headerText,
        footerText: action.footerText,
      });
      return;
    }

    await client.sendList({
      phoneNumberId: credentials.phoneNumberId,
      accessToken: credentials.accessToken,
      to: ctx.customerPhone,
      lastInboundAt: ctx.lastInboundAt,
      restaurantId: ctx.restaurantId,
      customerId: ctx.customerId,
      body: action.body,
      buttonText: action.buttonText,
      sections: action.sections,
      headerText: action.headerText,
      footerText: action.footerText,
    });
  };
}

export interface BotRunnerDeps {
  botRepo?: BotRepository;
  waRepo?: WhatsappRepository;
  orderRepo?: OrderRepository;
  orderSvc?: OrderService;
  publisher?: IEventPublisher;
  pushEnqueuer?: PushEnqueuer;
  storage?: IStorageProvider;
  whatsappClient?: IWhatsappClient;
  dispatchAction?: BotActionDispatcher;
  spamRedis?: Redis;
  spamMaxPerMin?: number;
  spamBlockMinutes?: number;
}

export async function handleInboundMessage(
  jobData: WhatsappInboundJobData,
  deps: BotRunnerDeps = {}
): Promise<BotStepResult | null> {
  return runWithTenantIfAbsent(jobData.restaurantId, () =>
    executeInboundTurn(jobData, deps)
  );
}

async function executeInboundTurn(
  jobData: WhatsappInboundJobData,
  deps: BotRunnerDeps = {}
): Promise<BotStepResult | null> {
  const botRepo = deps.botRepo ?? botRepository;
  const waRepo = deps.waRepo ?? whatsappRepository;
  const orderRepo = deps.orderRepo ?? orderRepository;
  const orderSvc = deps.orderSvc ?? orderService;
  const publisher = deps.publisher ?? eventPublisher;
  const pushEnqueuer = deps.pushEnqueuer ?? safeEnqueuePushNotification;
  const storage = deps.storage ?? storageProvider;
  const whatsappClient = deps.whatsappClient ?? metaWhatsappClient;
  const dispatchAction = deps.dispatchAction ?? defaultQueueDispatcher;

  const { restaurantId, customerId } = jobData;

  const [customer, conversation, hotel, menu] = await Promise.all([
    botRepo.findCustomerForBot(restaurantId, customerId),
    botRepo.findConversationForBot(restaurantId, customerId),
    botRepo.getHotelSettingsForBot(restaurantId),
    botRepo.getMenuForBot(restaurantId),
  ]);

  if (!customer || !hotel || hotel.is_active === false) {
    logger.warn(
      { restaurantId, customerId, messageId: jobData.messageId },
      "Skipping bot turn: customer or active hotel not found"
    );
    return null;
  }

  const spamMaxPerMin = deps.spamMaxPerMin ?? BOT_LIMITS.SPAM_MAX_MESSAGES_PER_MIN;
  const spamBlockMinutes = deps.spamBlockMinutes ?? BOT_LIMITS.SPAM_BLOCK_MINUTES;
  const spamClient = deps.spamRedis ?? redis;

  try {
    if (spamClient.status === "wait") {
      await spamClient.connect();
    }

    const spamResult = await checkCustomerSpamLimit(
      spamClient,
      restaurantId,
      customerId,
      spamMaxPerMin,
      spamBlockMinutes
    );

    if (spamResult.status === "blocked_silent") {
      logger.debug(
        { restaurantId, customerId, messageId: jobData.messageId },
        "Ignoring inbound WhatsApp message during active customer spam block"
      );
      return null;
    }

    if (spamResult.status === "newly_blocked") {
      const lang = normalizeBotLanguage(customer.language || hotel.default_language);
      logger.warn(
        { restaurantId, customerId, count: spamResult.count, blockMinutes: spamBlockMinutes },
        "Customer spam threshold exceeded; temporarily blocking customer"
      );
      await dispatchAction(
        {
          type: "send_text",
          body: t(lang, "errors.spamBlocked", { minutes: spamBlockMinutes }),
        },
        {
          restaurantId,
          customerId,
          customerPhone: customer.phone,
          lastInboundAt: customer.last_inbound_at,
        }
      );
      return null;
    }
  } catch (err) {
    if (deps.spamRedis) {
      throw err;
    }
    logger.warn(
      { restaurantId, customerId, errorMessage: maskSensitiveText((err as Error).message) },
      "Redis unavailable for spam check; proceeding without spam block"
    );
  }

  let lastOrder: { id: string; number: string; status: string } | null = null;
  if (conversation?.state === "CONFIRMED" && conversation.context_json) {
    const ctx = conversation.context_json as ConversationContext;
    if (ctx.lastOrderId) {
      const found = await orderRepo.findById(restaurantId, ctx.lastOrderId);
      if (found) {
        lastOrder = { id: found.id, number: found.number, status: found.status };
      }
    }
  }

  const latestNotReceivedOnlineOrder =
    jobData.messageType === "image" || jobData.messageType === "document"
      ? await orderRepo.findLatestNotReceivedOnlineOrder(restaurantId, customerId)
      : null;

  const inbound = parseInboundJobToBotInput(jobData);
  const stepResult = processBotTurn({
    customer: {
      id: customer.id,
      language: customer.language,
      last_address: customer.last_address,
    },
    conversation,
    lastOrder,
    latestNotReceivedOnlineOrder: latestNotReceivedOnlineOrder
      ? { id: latestNotReceivedOnlineOrder.id, number: latestNotReceivedOnlineOrder.number }
      : null,
    hotel,
    menu,
    inbound,
  });

  const savedConv = await botRepo.saveConversationTurn({
    restaurantId,
    customerId,
    conversationId: conversation?.id,
    state: stepResult.nextState,
    context: stepResult.nextContext,
    cart: stepResult.nextCart,
    humanUntil: stepResult.setHumanUntil,
    updateCustomerLanguage: stepResult.updateCustomerLanguage,
  });

  // Decrypt hotel WhatsApp credentials once if needed for markAsRead or media download
  let waCredentials: { phoneNumberId: string; accessToken: string } | null = null;
  const loadWaCredentials = async () => {
    if (waCredentials) return waCredentials;
    const creds = await waRepo.findWhatsappCredentialsByRestaurantId(restaurantId);
    if (!creds) return null;
    waCredentials = {
      phoneNumberId: creds.phone_number_id,
      accessToken: decryptWhatsappToken(creds.access_token_enc),
    };
    return waCredentials;
  };

  // Mark inbound message as read (best-effort)
  if (stepResult.markReadWaMessageId) {
    try {
      const creds = await loadWaCredentials();
      if (creds) {
        await whatsappClient.markAsRead({
          phoneNumberId: creds.phoneNumberId,
          accessToken: creds.accessToken,
          waMessageId: stepResult.markReadWaMessageId,
        });
      }
    } catch (err) {
      logger.warn(
        {
          restaurantId,
          waMessageId: stepResult.markReadWaMessageId,
          errorMessage: maskSensitiveText((err as Error).message),
        },
        "Failed to mark inbound WhatsApp message as read (non-fatal)"
      );
    }
  }

  const activeLanguage = normalizeBotLanguage(
    stepResult.updateCustomerLanguage ?? customer.language ?? hotel.default_language
  );
  const actionsToSend: BotOutboundAction[] = [...stepResult.outboundActions];

  // Execute checkout & persistence side effects
  for (const effect of stepResult.sideEffects ?? []) {
    if (effect.type === "update_customer_address") {
      await botRepo.updateCustomerLastAddress(restaurantId, customerId, effect.address);
      continue;
    }

    if (effect.type === "cancel_last_order") {
      await orderSvc.cancelOrderByCustomer(restaurantId, effect.orderId);
      continue;
    }

    if (effect.type === "reupload_payment_proof") {
      const creds = await loadWaCredentials();
      if (!creds) {
        throw new Error(`Missing WhatsApp credentials for hotel ${restaurantId}`);
      }

      const downloaded = await whatsappClient.downloadMedia({
        accessToken: creds.accessToken,
        mediaId: effect.mediaId,
      });

      const resolvedMime = normalizeProofMimeType(downloaded.mimeType || effect.mimeTypeHint);
      if (!ALLOWED_PROOF_MIME_TYPES.has(resolvedMime)) {
        actionsToSend.push({
          type: "send_text",
          body: t(activeLanguage, "payment.invalidProofType"),
        });
        continue;
      }

      if (downloaded.buffer.byteLength > BOT_LIMITS.MAX_PROOF_FILE_BYTES) {
        const maxMb = Math.round(BOT_LIMITS.MAX_PROOF_FILE_BYTES / (1024 * 1024));
        actionsToSend.push({
          type: "send_text",
          body: t(activeLanguage, "payment.proofTooLarge", { maxMb }),
        });
        continue;
      }

      const stored = await storage.savePaymentProof({
        restaurantId,
        buffer: downloaded.buffer,
        mimeType: resolvedMime,
      });

      const updatedOrder = await orderSvc.attachReuploadedPaymentProof(
        restaurantId,
        effect.orderId,
        stored.storageKey
      );

      actionsToSend.push({
        type: "send_text",
        body: t(activeLanguage, "payment.proofReuploaded", {
          orderNumber: updatedOrder.number,
          hotelName: hotel.name || "Restaurant",
        }),
      });
      continue;
    }

    if (effect.type === "create_cod_order") {
      const cart = parseCart(conversation?.cart_json);
      const createdOrder = await orderSvc.createOrder(restaurantId, {
        customer_id: customerId,
        type: effect.orderType === "dine_in" ? OrderType.dine_in : OrderType.delivery,
        payment_method: PaymentMethod.cod,
        items: cart.items.map((entry) => ({
          menu_item_id: entry.menuItemId,
          qty: entry.qty,
        })),
        address: effect.address,
        note: effect.note,
      });

      const confirmedContext: ConversationContext = {
        languageSelected: true,
        lastOrderId: createdOrder.id,
        lastOrderNumber: createdOrder.number,
      };
      await botRepo.saveConversationTurn({
        restaurantId,
        customerId,
        conversationId: savedConv.id,
        state: "CONFIRMED",
        context: confirmedContext,
        cart: null,
      });

      actionsToSend.push({
        type: "send_text",
        body: t(activeLanguage, "order.confirmedCod", {
          orderNumber: createdOrder.number,
          total: formatMoney(createdOrder.total, hotel.currency),
        }),
      });
      continue;
    }

    if (effect.type === "create_online_order_with_proof") {
      const creds = await loadWaCredentials();
      if (!creds) {
        throw new Error(`Missing WhatsApp credentials for hotel ${restaurantId}`);
      }

      const downloaded = await whatsappClient.downloadMedia({
        accessToken: creds.accessToken,
        mediaId: effect.mediaId,
      });

      const resolvedMime = normalizeProofMimeType(downloaded.mimeType || effect.mimeTypeHint);
      if (!ALLOWED_PROOF_MIME_TYPES.has(resolvedMime)) {
        actionsToSend.push({
          type: "send_text",
          body: t(activeLanguage, "payment.invalidProofType"),
        });
        continue;
      }

      if (downloaded.buffer.byteLength > BOT_LIMITS.MAX_PROOF_FILE_BYTES) {
        const maxMb = Math.round(BOT_LIMITS.MAX_PROOF_FILE_BYTES / (1024 * 1024));
        actionsToSend.push({
          type: "send_text",
          body: t(activeLanguage, "payment.proofTooLarge", { maxMb }),
        });
        continue;
      }

      const stored = await storage.savePaymentProof({
        restaurantId,
        buffer: downloaded.buffer,
        mimeType: resolvedMime,
      });

      const cart = parseCart(conversation?.cart_json);
      const createdOrder = await orderSvc.createOrder(restaurantId, {
        customer_id: customerId,
        type: effect.orderType === "dine_in" ? OrderType.dine_in : OrderType.delivery,
        payment_method: PaymentMethod.online,
        items: cart.items.map((entry) => ({
          menu_item_id: entry.menuItemId,
          qty: entry.qty,
        })),
        address: effect.address,
        note: effect.note,
        payment_proof_storage_key: stored.storageKey,
      });

      await publisher.publishOrderEvent({
        type: "payment_proof.received",
        order: createdOrder,
        statusChanged: false,
      });

      await pushEnqueuer({
        type: "payment_proof.received",
        restaurantId: createdOrder.restaurant_id,
        orderId: createdOrder.id,
        orderNumber: createdOrder.number,
        totalMinor: createdOrder.total,
      });

      const confirmedContext: ConversationContext = {
        languageSelected: true,
        lastOrderId: createdOrder.id,
        lastOrderNumber: createdOrder.number,
      };
      await botRepo.saveConversationTurn({
        restaurantId,
        customerId,
        conversationId: savedConv.id,
        state: "CONFIRMED",
        context: confirmedContext,
        cart: null,
      });

      actionsToSend.push({
        type: "send_text",
        body: t(activeLanguage, "order.confirmedOnline", {
          orderNumber: createdOrder.number,
          total: formatMoney(createdOrder.total, hotel.currency),
        }),
      });
    }
  }

  for (const action of actionsToSend) {
    await dispatchAction(action, {
      restaurantId,
      customerId,
      customerPhone: customer.phone,
      lastInboundAt: customer.last_inbound_at,
    });
  }

  return stepResult;
}
