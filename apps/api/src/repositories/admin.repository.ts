import { Prisma, Role } from "@prisma/client";
import { systemPrisma as prisma } from "../config/prisma";
import { AppError } from "../utils/errors";

export const DEFAULT_OPEN_HOURS = {
  monday: { open: "09:00", close: "23:00" },
  tuesday: { open: "09:00", close: "23:00" },
  wednesday: { open: "09:00", close: "23:00" },
  thursday: { open: "09:00", close: "23:00" },
  friday: { open: "09:00", close: "23:00" },
  saturday: { open: "09:00", close: "23:00" },
  sunday: { open: "09:00", close: "23:00" },
} as const;

export interface CreateRestaurantTxInput {
  name: string;
  slug: string;
  currency: string;
  timezone: string;
  defaultLanguage: string;
  ownerName: string;
  ownerEmail: string;
  ownerPasswordHash: string;
}

export class AdminRepository {
  async findBySlug(slug: string) {
    return prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, slug: true },
    });
  }

  async findRestaurantById(id: string) {
    return prisma.restaurant.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        slug: true,
        currency: true,
        timezone: true,
        default_language: true,
        is_active: true,
        created_at: true,
        updated_at: true,
      },
    });
  }

  /**
   * Atomically creates a restaurant, its default settings (open_hours, bot/notification defaults),
   * the owner user (must_change_password=true), and the owner's notification_settings row in ONE transaction.
   */
  async createRestaurantWithOwnerAndDefaults(input: CreateRestaurantTxInput) {
    return prisma.$transaction(async (tx) => {
      const restaurant = await tx.restaurant.create({
        data: {
          name: input.name,
          slug: input.slug,
          currency: input.currency,
          timezone: input.timezone,
          default_language: input.defaultLanguage,
          open_hours: DEFAULT_OPEN_HOURS as unknown as Prisma.InputJsonValue,
          delivery_fee: 0,
          minimum_order: 0,
          delivery_area: null,
          payment_account: null,
          payment_instructions: null,
          bot_welcome_en: null,
          bot_welcome_ar: null,
          bot_welcome_ur: null,
          bot_payment_en: null,
          bot_payment_ar: null,
          bot_payment_ur: null,
          email_notifications: true,
          daily_summary_email: false,
          push_notifications: true,
          sound_notifications: true,
          notification_email: input.ownerEmail,
          is_active: true,
        },
        select: {
          id: true,
          name: true,
          slug: true,
          currency: true,
          timezone: true,
          default_language: true,
          open_hours: true,
          delivery_fee: true,
          minimum_order: true,
          email_notifications: true,
          daily_summary_email: true,
          push_notifications: true,
          sound_notifications: true,
          notification_email: true,
          is_active: true,
          created_at: true,
          updated_at: true,
        },
      });

      const owner = await tx.user.create({
        data: {
          restaurant_id: restaurant.id,
          name: input.ownerName,
          email: input.ownerEmail,
          password_hash: input.ownerPasswordHash,
          role: Role.owner,
          language: input.defaultLanguage,
          is_active: true,
          must_change_password: true,
        },
        select: {
          id: true,
          restaurant_id: true,
          name: true,
          email: true,
          role: true,
          language: true,
          is_active: true,
          must_change_password: true,
          created_at: true,
        },
      });

      const notificationSettings = await tx.notificationSetting.create({
        data: {
          restaurant_id: restaurant.id,
          user_id: owner.id,
          email_on_new_order: true,
          daily_summary: false,
          push_enabled: true,
        },
        select: {
          id: true,
          restaurant_id: true,
          user_id: true,
          email_on_new_order: true,
          daily_summary: true,
          push_enabled: true,
        },
      });

      return { restaurant, owner, notificationSettings };
    });
  }

  async findManyRestaurants(options: {
    search?: string;
    isActive?: boolean;
    skip: number;
    take: number;
  }) {
    const where: Prisma.RestaurantWhereInput = {};

    if (options.isActive !== undefined) {
      where.is_active = options.isActive;
    }

    if (options.search && options.search.trim()) {
      const term = options.search.trim();
      where.OR = [
        { name: { contains: term, mode: "insensitive" } },
        { slug: { contains: term, mode: "insensitive" } },
      ];
    }

    const [restaurants, total] = await Promise.all([
      prisma.restaurant.findMany({
        where,
        select: {
          id: true,
          name: true,
          slug: true,
          currency: true,
          timezone: true,
          default_language: true,
          is_active: true,
          created_at: true,
          updated_at: true,
          whatsapp: {
            select: {
              phone_number_id: true,
              waba_id: true,
            },
          },
          users: {
            where: { role: Role.owner },
            take: 1,
            orderBy: { created_at: "asc" },
            select: {
              id: true,
              name: true,
              email: true,
              is_active: true,
              must_change_password: true,
            },
          },
        },
        orderBy: { created_at: "desc" },
        skip: options.skip,
        take: options.take,
      }),
      prisma.restaurant.count({ where }),
    ]);

    return [restaurants, total] as const;
  }

  async updateRestaurantActiveStatus(id: string, isActive: boolean) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.restaurant.findUnique({
        where: { id },
        select: { id: true },
      });

      if (!existing) {
        throw AppError.notFound("Restaurant not found");
      }

      const updated = await tx.restaurant.update({
        where: { id },
        data: { is_active: isActive },
        select: {
          id: true,
          name: true,
          slug: true,
          currency: true,
          timezone: true,
          default_language: true,
          is_active: true,
          created_at: true,
          updated_at: true,
        },
      });

      if (!isActive) {
        await tx.refreshToken.updateMany({
          where: {
            restaurant_id: id,
            revoked_at: null,
          },
          data: {
            revoked_at: new Date(),
          },
        });
      }

      return updated;
    });
  }
}

export const adminRepository = new AdminRepository();
