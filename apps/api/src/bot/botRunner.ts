import { BotRepository, botRepository } from "../repositories/bot.repository";
import {
  WhatsappRepository,
  whatsappRepository,
} from "../repositories/whatsapp.repository";
import type { WhatsappInboundJobData } from "../queues/whatsapp.queue";
import { enqueueOutboundMessage } from "../queues/whatsappOutbound.queue";
import { logger } from "../utils/logger";
import type { IWhatsappClient } from "../whatsapp/client.interface";
import { metaWhatsappClient } from "../whatsapp/metaClient";
import { decryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { processBotTurn } from "./stateMachine";
import type { BotOutboundAction, BotStepResult, InboundBotInput } from "./types";

export function parseInboundJobToBotInput(jobData: WhatsappInboundJobData): InboundBotInput {
  let interactive: InboundBotInput["interactive"] = null;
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
  }

  return {
    waMessageId: jobData.waMessageId,
    type: jobData.messageType,
    text,
    interactive,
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
  whatsappClient?: IWhatsappClient;
  dispatchAction?: BotActionDispatcher;
}

export async function handleInboundMessage(
  jobData: WhatsappInboundJobData,
  deps: BotRunnerDeps = {}
): Promise<BotStepResult | null> {
  const botRepo = deps.botRepo ?? botRepository;
  const waRepo = deps.waRepo ?? whatsappRepository;
  const whatsappClient = deps.whatsappClient ?? metaWhatsappClient;
  const dispatchAction = deps.dispatchAction ?? defaultQueueDispatcher;

  const { restaurantId, customerId } = jobData;

  const [customer, conversation, hotel, menu] = await Promise.all([
    botRepo.findCustomerForBot(restaurantId, customerId),
    botRepo.findConversationForBot(restaurantId, customerId),
    botRepo.getHotelSettingsForBot(restaurantId),
    botRepo.getMenuForBot(restaurantId),
  ]);

  if (!customer || !hotel) {
    logger.warn(
      { restaurantId, customerId, messageId: jobData.messageId },
      "Skipping bot turn: customer or hotel not found"
    );
    return null;
  }

  const inbound = parseInboundJobToBotInput(jobData);
  const stepResult = processBotTurn({
    customer: { id: customer.id, language: customer.language },
    conversation,
    hotel,
    menu,
    inbound,
  });

  await botRepo.saveConversationTurn({
    restaurantId,
    customerId,
    conversationId: conversation?.id,
    state: stepResult.nextState,
    context: stepResult.nextContext,
    cart: stepResult.nextCart,
    humanUntil: stepResult.setHumanUntil,
    updateCustomerLanguage: stepResult.updateCustomerLanguage,
  });

  // Mark inbound message as read (best-effort)
  if (stepResult.markReadWaMessageId) {
    try {
      const creds = await waRepo.findWhatsappCredentialsByRestaurantId(restaurantId);
      if (creds) {
        const accessToken = decryptWhatsappToken(creds.access_token_enc);
        await whatsappClient.markAsRead({
          phoneNumberId: creds.phone_number_id,
          accessToken,
          waMessageId: stepResult.markReadWaMessageId,
        });
      }
    } catch (err) {
      logger.warn(
        {
          restaurantId,
          waMessageId: stepResult.markReadWaMessageId,
          errorMessage: (err as Error).message,
        },
        "Failed to mark inbound WhatsApp message as read (non-fatal)"
      );
    }
  }

  for (const action of stepResult.outboundActions) {
    await dispatchAction(action, {
      restaurantId,
      customerId,
      customerPhone: customer.phone,
      lastInboundAt: customer.last_inbound_at,
    });
  }

  return stepResult;
}
