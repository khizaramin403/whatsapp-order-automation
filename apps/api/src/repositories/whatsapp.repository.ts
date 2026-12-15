import { Customer, Message, Prisma } from "@prisma/client";
import { prisma, systemPrisma } from "../config/prisma";
import { AppError } from "../utils/errors";

export interface RestaurantByPhoneResult {
  id: string;
  restaurant_id: string;
  phone_number_id: string;
  restaurant: {
    id: string;
    name: string;
    is_active: boolean;
    default_language: string;
  };
}

export interface CreateInboundMessageInput {
  restaurantId: string;
  customerId: string;
  waMessageId: string;
  type: string;
  body: string | null;
}

export interface CreateInboundMessageResult {
  created: boolean;
  message: Message | null;
}

export interface CreateOutboundMessageInput {
  restaurantId: string;
  customerId: string;
  waMessageId: string;
  type: string;
  body: string | null;
}

export interface WhatsappCredentialsRecord {
  restaurant_id: string;
  phone_number_id: string;
  waba_id: string;
  access_token_enc: string;
  restaurant?: {
    is_active: boolean;
  };
}

export interface CustomerOutboundRecord {
  id: string;
  restaurant_id: string;
  phone: string;
  last_inbound_at: Date | null;
}

export class WhatsappRepository {
  private assertRestaurantId(restaurantId: string): void {
    if (!restaurantId || typeof restaurantId !== "string" || restaurantId.trim() === "") {
      throw AppError.forbidden("Tenant restaurant ID is required for WhatsApp operations");
    }
  }

  async findRestaurantByPhoneNumberId(
    phoneNumberId: string
  ): Promise<RestaurantByPhoneResult | null> {
    if (!phoneNumberId || phoneNumberId.trim() === "") {
      return null;
    }

    return systemPrisma.restaurantWhatsapp.findUnique({
      where: { phone_number_id: phoneNumberId },
      select: {
        id: true,
        restaurant_id: true,
        phone_number_id: true,
        restaurant: {
          select: {
            id: true,
            name: true,
            is_active: true,
            default_language: true,
          },
        },
      },
    });
  }

  async findWhatsappCredentialsByRestaurantId(
    restaurantId: string
  ): Promise<WhatsappCredentialsRecord | null> {
    this.assertRestaurantId(restaurantId);

    return prisma.restaurantWhatsapp.findUnique({
      where: { restaurant_id: restaurantId },
      select: {
        restaurant_id: true,
        phone_number_id: true,
        waba_id: true,
        access_token_enc: true,
        restaurant: {
          select: {
            is_active: true,
          },
        },
      },
    });
  }

  async upsertWhatsappConnection(input: {
    restaurantId: string;
    phoneNumberId: string;
    wabaId: string;
    accessTokenEnc: string;
  }) {
    this.assertRestaurantId(input.restaurantId);

    const restaurant = await systemPrisma.restaurant.findUnique({
      where: { id: input.restaurantId },
      select: { id: true },
    });
    if (!restaurant) {
      throw AppError.notFound(`Restaurant not found: ${input.restaurantId}`);
    }

    const existingWithPhone = await systemPrisma.restaurantWhatsapp.findUnique({
      where: { phone_number_id: input.phoneNumberId },
      select: { restaurant_id: true },
    });
    if (existingWithPhone && existingWithPhone.restaurant_id !== input.restaurantId) {
      throw AppError.conflict(
        `WhatsApp phone_number_id '${input.phoneNumberId}' is already connected to another hotel (${existingWithPhone.restaurant_id}). Each hotel must have a unique phone_number_id.`
      );
    }

    try {
      return await systemPrisma.restaurantWhatsapp.upsert({
        where: { restaurant_id: input.restaurantId },
        create: {
          restaurant_id: input.restaurantId,
          phone_number_id: input.phoneNumberId,
          waba_id: input.wabaId,
          access_token_enc: input.accessTokenEnc,
        },
        update: {
          phone_number_id: input.phoneNumberId,
          waba_id: input.wabaId,
          access_token_enc: input.accessTokenEnc,
        },
        select: {
          id: true,
          restaurant_id: true,
          phone_number_id: true,
          waba_id: true,
          updated_at: true,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw AppError.conflict(
          `WhatsApp phone_number_id '${input.phoneNumberId}' is already connected to another hotel. Each hotel must have a unique phone_number_id.`
        );
      }
      throw error;
    }
  }

  async upsertCustomerByPhone(
    restaurantId: string,
    phone: string,
    name: string | null,
    defaultLanguage = "en",
    inboundAt: Date = new Date()
  ): Promise<Customer> {
    this.assertRestaurantId(restaurantId);

    const displayName = name && name.trim().length > 0 ? name.trim() : "WhatsApp Customer";

    return prisma.customer.upsert({
      where: {
        restaurant_id_phone: {
          restaurant_id: restaurantId,
          phone,
        },
      },
      create: {
        restaurant_id: restaurantId,
        phone,
        name: displayName,
        language: defaultLanguage || "en",
        last_inbound_at: inboundAt,
      },
      update: {
        ...(name && name.trim().length > 0 ? { name: name.trim() } : {}),
        last_inbound_at: inboundAt,
      },
    });
  }

  /**
   * Upserts a customer when an owner-originated Coexistence echo arrives,
   * without touching last_inbound_at (only customer inbound messages open the 24h window).
   */
  async upsertCustomerForEcho(
    restaurantId: string,
    phone: string,
    name: string | null,
    defaultLanguage = "en"
  ): Promise<Customer> {
    this.assertRestaurantId(restaurantId);

    const displayName = name && name.trim().length > 0 ? name.trim() : "WhatsApp Customer";

    return prisma.customer.upsert({
      where: {
        restaurant_id_phone: {
          restaurant_id: restaurantId,
          phone,
        },
      },
      create: {
        restaurant_id: restaurantId,
        phone,
        name: displayName,
        language: defaultLanguage || "en",
        last_inbound_at: null,
      },
      update: {
        ...(name && name.trim().length > 0 ? { name: name.trim() } : {}),
      },
    });
  }

  async findCustomerForOutbound(
    restaurantId: string,
    customerId: string
  ): Promise<CustomerOutboundRecord | null> {
    this.assertRestaurantId(restaurantId);

    return prisma.customer.findFirst({
      where: {
        id: customerId,
        restaurant_id: restaurantId,
      },
      select: {
        id: true,
        restaurant_id: true,
        phone: true,
        last_inbound_at: true,
      },
    });
  }

  async createInboundMessageIfNotExists(
    input: CreateInboundMessageInput
  ): Promise<CreateInboundMessageResult> {
    return this.createMessageIfNotExists(input, "inbound");
  }

  /**
   * Stores an owner-originated Coexistence echo message as outbound, ignoring duplicates.
   */
  async createEchoMessageIfNotExists(
    input: CreateOutboundMessageInput
  ): Promise<CreateInboundMessageResult> {
    return this.createMessageIfNotExists(input, "outbound");
  }

  private async createMessageIfNotExists(
    input: CreateInboundMessageInput,
    direction: "inbound" | "outbound"
  ): Promise<CreateInboundMessageResult> {
    this.assertRestaurantId(input.restaurantId);

    try {
      const message = await prisma.message.create({
        data: {
          restaurant_id: input.restaurantId,
          customer_id: input.customerId,
          wa_message_id: input.waMessageId,
          direction,
          type: input.type,
          body: input.body,
        },
      });

      return { created: true, message };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return { created: false, message: null };
      }
      throw error;
    }
  }

  async createOutboundMessage(input: CreateOutboundMessageInput): Promise<Message> {
    this.assertRestaurantId(input.restaurantId);

    return prisma.message.create({
      data: {
        restaurant_id: input.restaurantId,
        customer_id: input.customerId,
        wa_message_id: input.waMessageId,
        direction: "outbound",
        type: input.type,
        body: input.body,
      },
    });
  }

  async findOrderEventNotificationState(
    restaurantId: string,
    orderEventId: string
  ): Promise<{ id: string; customer_notified: boolean | null } | null> {
    this.assertRestaurantId(restaurantId);

    return prisma.orderEvent.findFirst({
      where: {
        id: orderEventId,
        restaurant_id: restaurantId,
      },
      select: {
        id: true,
        customer_notified: true,
      },
    });
  }

  async markOrderEventCustomerNotified(
    restaurantId: string,
    orderEventId: string,
    notified: boolean
  ): Promise<void> {
    this.assertRestaurantId(restaurantId);

    await prisma.orderEvent.updateMany({
      where: {
        id: orderEventId,
        restaurant_id: restaurantId,
      },
      data: {
        customer_notified: notified,
      },
    });
  }
}

export const whatsappRepository = new WhatsappRepository();
