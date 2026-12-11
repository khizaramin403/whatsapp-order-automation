import { Customer, Message, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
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

    return prisma.restaurantWhatsapp.findUnique({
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

  async upsertCustomerByPhone(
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
      },
      update: name && name.trim().length > 0 ? { name: name.trim() } : {},
    });
  }

  async createInboundMessageIfNotExists(
    input: CreateInboundMessageInput
  ): Promise<CreateInboundMessageResult> {
    this.assertRestaurantId(input.restaurantId);

    try {
      const message = await prisma.message.create({
        data: {
          restaurant_id: input.restaurantId,
          customer_id: input.customerId,
          wa_message_id: input.waMessageId,
          direction: "inbound",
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
}

export const whatsappRepository = new WhatsappRepository();
