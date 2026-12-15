import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { CacheService } from "../services/cache.service";
import { AppError } from "../utils/errors";
import type { BotLanguage } from "../bot/i18n";
import type {
  BotHotelSettings,
  BotMenuCategory,
  BotMenuData,
  BotMenuItem,
  BotState,
  ConversationContext,
  MenuTranslationRecord,
} from "../bot/types";

export interface BotCustomerRecord {
  id: string;
  restaurant_id: string;
  phone: string;
  language: string;
  last_address: string | null;
  last_inbound_at: Date | null;
}

export interface BotConversationRecord {
  id: string;
  restaurant_id: string;
  customer_id: string;
  state: string;
  cart_json: unknown;
  context_json: unknown;
  human_until: Date | null;
  updated_at: Date;
}

export class BotRepository {
  private assertRestaurantId(restaurantId: string): void {
    if (!restaurantId || typeof restaurantId !== "string" || restaurantId.trim() === "") {
      throw AppError.forbidden("Tenant restaurant ID is required for bot operations");
    }
  }

  async findCustomerForBot(
    restaurantId: string,
    customerId: string
  ): Promise<BotCustomerRecord | null> {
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
        language: true,
        last_address: true,
        last_inbound_at: true,
      },
    });
  }

  async updateCustomerLastAddress(
    restaurantId: string,
    customerId: string,
    address: string
  ): Promise<void> {
    this.assertRestaurantId(restaurantId);

    await prisma.customer.updateMany({
      where: {
        id: customerId,
        restaurant_id: restaurantId,
      },
      data: {
        last_address: address,
      },
    });
  }

  async findConversationForBot(
    restaurantId: string,
    customerId: string
  ): Promise<BotConversationRecord | null> {
    this.assertRestaurantId(restaurantId);

    return prisma.conversation.findFirst({
      where: {
        restaurant_id: restaurantId,
        customer_id: customerId,
      },
      orderBy: { updated_at: "desc" },
      select: {
        id: true,
        restaurant_id: true,
        customer_id: true,
        state: true,
        cart_json: true,
        context_json: true,
        human_until: true,
        updated_at: true,
      },
    });
  }

  /**
   * Transitions a customer's conversation into HUMAN takeover mode until humanUntil,
   * preserving any existing cart and context. Used by Coexistence echo handling.
   */
  async setHumanTakeover(
    restaurantId: string,
    customerId: string,
    humanUntil: Date
  ): Promise<BotConversationRecord> {
    this.assertRestaurantId(restaurantId);

    const existing = await this.findConversationForBot(restaurantId, customerId);
    if (existing) {
      return prisma.conversation.update({
        where: {
          id: existing.id,
          restaurant_id: restaurantId,
        },
        data: {
          state: "HUMAN",
          human_until: humanUntil,
        },
        select: {
          id: true,
          restaurant_id: true,
          customer_id: true,
          state: true,
          cart_json: true,
          context_json: true,
          human_until: true,
          updated_at: true,
        },
      });
    }

    return prisma.conversation.create({
      data: {
        restaurant_id: restaurantId,
        customer_id: customerId,
        state: "HUMAN",
        human_until: humanUntil,
        context_json: {},
      },
      select: {
        id: true,
        restaurant_id: true,
        customer_id: true,
        state: true,
        cart_json: true,
        context_json: true,
        human_until: true,
        updated_at: true,
      },
    });
  }

  async saveConversationTurn(input: {
    restaurantId: string;
    customerId: string;
    conversationId?: string | null;
    state: BotState;
    context: ConversationContext;
    cart: unknown;
    humanUntil?: Date | null;
    updateCustomerLanguage?: BotLanguage;
  }): Promise<BotConversationRecord> {
    this.assertRestaurantId(input.restaurantId);

    return prisma.$transaction(async (tx) => {
      if (input.updateCustomerLanguage) {
        await tx.customer.updateMany({
          where: {
            id: input.customerId,
            restaurant_id: input.restaurantId,
          },
          data: { language: input.updateCustomerLanguage },
        });
      }

      const cartJsonValue =
        input.cart === null || input.cart === undefined
          ? Prisma.DbNull
          : (input.cart as Prisma.InputJsonValue);
      const contextJsonValue = input.context as unknown as Prisma.InputJsonValue;

      if (input.conversationId) {
        return tx.conversation.update({
          where: {
            id: input.conversationId,
            restaurant_id: input.restaurantId,
          },
          data: {
            state: input.state,
            context_json: contextJsonValue,
            cart_json: cartJsonValue,
            ...(input.humanUntil !== undefined ? { human_until: input.humanUntil } : {}),
          },
          select: {
            id: true,
            restaurant_id: true,
            customer_id: true,
            state: true,
            cart_json: true,
            context_json: true,
            human_until: true,
            updated_at: true,
          },
        });
      }

      return tx.conversation.create({
        data: {
          restaurant_id: input.restaurantId,
          customer_id: input.customerId,
          state: input.state,
          context_json: contextJsonValue,
          cart_json: cartJsonValue,
          ...(input.humanUntil !== undefined ? { human_until: input.humanUntil } : {}),
        },
        select: {
          id: true,
          restaurant_id: true,
          customer_id: true,
          state: true,
          cart_json: true,
          context_json: true,
          human_until: true,
          updated_at: true,
        },
      });
    });
  }

  async getHotelSettingsForBot(restaurantId: string): Promise<BotHotelSettings | null> {
    this.assertRestaurantId(restaurantId);

    const cacheKey = `cache:settings:${restaurantId}`;
    const cached = await CacheService.get<BotHotelSettings>(cacheKey);
    if (cached && "timezone" in cached && "open_hours" in cached) {
      return cached;
    }

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        name: true,
        is_active: true,
        currency: true,
        default_language: true,
        timezone: true,
        open_hours: true,
        delivery_fee: true,
        minimum_order: true,
        delivery_area: true,
        payment_account: true,
        payment_instructions: true,
        bot_welcome_en: true,
        bot_welcome_ar: true,
        bot_welcome_ur: true,
        bot_payment_en: true,
        bot_payment_ar: true,
        bot_payment_ur: true,
      },
    });

    if (!restaurant) return null;

    await CacheService.set(cacheKey, restaurant, 600);
    return restaurant;
  }

  async getMenuForBot(restaurantId: string): Promise<BotMenuData> {
    this.assertRestaurantId(restaurantId);

    // Matches `cache:menu:*:${restaurantId}` pattern invalidated by MenuService
    const cacheKey = `cache:menu:bot:${restaurantId}`;
    const cached = await CacheService.get<BotMenuData>(cacheKey);
    if (cached) {
      return cached;
    }

    const [rawCategories, rawItems, rawTranslations] = await Promise.all([
      prisma.menuCategory.findMany({
        where: { restaurant_id: restaurantId },
        orderBy: { sort_order: "asc" },
        select: { id: true, sort_order: true },
      }),
      prisma.menuItem.findMany({
        where: { restaurant_id: restaurantId },
        orderBy: { sort_order: "asc" },
        select: {
          id: true,
          category_id: true,
          price: true,
          is_available: true,
          sort_order: true,
        },
      }),
      prisma.menuTranslation.findMany({
        where: { restaurant_id: restaurantId },
        select: {
          entity_type: true,
          entity_id: true,
          language: true,
          name: true,
          description: true,
          aliases: true,
        },
      }),
    ]);

    const categoryTranslations = new Map<string, MenuTranslationRecord[]>();
    const itemTranslations = new Map<string, MenuTranslationRecord[]>();

    for (const tr of rawTranslations) {
      const target =
        tr.entity_type === "category"
          ? categoryTranslations
          : tr.entity_type === "item"
            ? itemTranslations
            : null;
      if (!target) continue;

      const list = target.get(tr.entity_id) ?? [];
      list.push({
        language: tr.language,
        name: tr.name,
        description: tr.description,
        aliases: tr.aliases,
      });
      target.set(tr.entity_id, list);
    }

    const categories: BotMenuCategory[] = rawCategories.map((cat) => ({
      id: cat.id,
      sort_order: cat.sort_order,
      translations: categoryTranslations.get(cat.id) ?? [],
    }));

    const items: BotMenuItem[] = rawItems.map((item) => ({
      id: item.id,
      category_id: item.category_id,
      price: item.price,
      is_available: item.is_available,
      sort_order: item.sort_order,
      translations: itemTranslations.get(item.id) ?? [],
    }));

    const menu: BotMenuData = { categories, items };
    await CacheService.set(cacheKey, menu, 600);
    return menu;
  }
}

export const botRepository = new BotRepository();
