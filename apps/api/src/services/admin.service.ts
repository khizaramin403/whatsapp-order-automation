import crypto from "crypto";
import bcrypt from "bcrypt";
import { Prisma, Role } from "@prisma/client";
import { adminRepository, AdminRepository } from "../repositories/admin.repository";
import { userRepository, UserRepository } from "../repositories/user.repository";
import { CacheService } from "./cache.service";
import { upsertHotelDailySummarySchedule } from "../queues/email.queue";
import { AppError } from "../utils/errors";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { parsePagination, buildPaginationMeta, PaginationMeta } from "../utils/pagination";
import type { AccessTokenPayload } from "./auth.service";

export interface CreateRestaurantServiceInput {
  name: string;
  slug?: string;
  currency?: string;
  timezone?: string;
  default_language?: "en" | "ar" | "ur-Latn";
  owner_name: string;
  owner_email: string;
}

export interface ListRestaurantsQuery {
  search?: string;
  is_active?: boolean;
  page?: unknown;
  pageSize?: unknown;
}

const TEMP_PASSWORD_UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const TEMP_PASSWORD_LOWER = "abcdefghijkmnopqrstuvwxyz";
const TEMP_PASSWORD_DIGITS = "23456789";
const TEMP_PASSWORD_SYMBOLS = "!@#$%&*";

function pickRandomChar(charset: string): string {
  return charset[crypto.randomInt(0, charset.length)];
}

/**
 * Generates a cryptographically random 14-character temporary password.
 */
export function generateTemporaryPassword(): string {
  const all =
    TEMP_PASSWORD_UPPER +
    TEMP_PASSWORD_LOWER +
    TEMP_PASSWORD_DIGITS +
    TEMP_PASSWORD_SYMBOLS;

  const chars = [
    pickRandomChar(TEMP_PASSWORD_UPPER),
    pickRandomChar(TEMP_PASSWORD_LOWER),
    pickRandomChar(TEMP_PASSWORD_DIGITS),
    pickRandomChar(TEMP_PASSWORD_SYMBOLS),
  ];

  for (let i = chars.length; i < 14; i++) {
    chars.push(pickRandomChar(all));
  }

  // Fisher-Yates shuffle with crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join("");
}

export function slugifyRestaurantName(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "hotel";
}

function isValidTimeZone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export class AdminService {
  constructor(
    private readonly adminRepo: AdminRepository = adminRepository,
    private readonly userRepo: UserRepository = userRepository
  ) {}

  private assertSuperAdmin(user: AccessTokenPayload): void {
    if (user.role !== Role.super_admin) {
      throw AppError.forbidden("Only super_admin can perform this action");
    }
  }

  private async resolveUniqueSlug(name: string, explicitSlug?: string): Promise<string> {
    if (explicitSlug !== undefined) {
      const normalized = explicitSlug.trim().toLowerCase();
      const existing = await this.adminRepo.findBySlug(normalized);
      if (existing) {
        throw AppError.conflict(`Restaurant slug '${normalized}' is already in use`);
      }
      return normalized;
    }

    const base = slugifyRestaurantName(name);
    const existingBase = await this.adminRepo.findBySlug(base);
    if (!existingBase) {
      return base;
    }

    for (let attempt = 2; attempt <= 20; attempt++) {
      const candidate = `${base}-${attempt}`;
      const existing = await this.adminRepo.findBySlug(candidate);
      if (!existing) {
        return candidate;
      }
    }

    return `${base}-${crypto.randomBytes(3).toString("hex")}`;
  }

  /**
   * Shared onboarding logic used by both POST /api/v1/admin/restaurants and `pnpm --filter @app/api hotel:create`.
   */
  async createRestaurant(
    input: CreateRestaurantServiceInput,
    callerUser?: AccessTokenPayload
  ) {
    if (callerUser) {
      this.assertSuperAdmin(callerUser);
    }

    const name = input.name.trim();
    const ownerName = input.owner_name.trim();
    const ownerEmail = input.owner_email.trim().toLowerCase();
    const currency = (input.currency?.trim() || "PKR").toUpperCase();
    const timezone = input.timezone?.trim() || "Asia/Karachi";
    const defaultLanguage = input.default_language || "en";

    if (!isValidTimeZone(timezone)) {
      throw AppError.validation(`Invalid timezone: ${timezone}`);
    }

    const existingOwner = await this.userRepo.findByEmail(ownerEmail);
    if (existingOwner) {
      throw AppError.conflict("A user with this owner email already exists");
    }

    const slug = await this.resolveUniqueSlug(name, input.slug);
    const temporaryPassword = generateTemporaryPassword();
    const ownerPasswordHash = await bcrypt.hash(temporaryPassword, 10);

    try {
      const created = await this.adminRepo.createRestaurantWithOwnerAndDefaults({
        name,
        slug,
        currency,
        timezone,
        defaultLanguage,
        ownerName,
        ownerEmail,
        ownerPasswordHash,
      });

      return {
        restaurant: created.restaurant,
        owner: created.owner,
        notification_settings: created.notificationSettings,
        // Shown ONCE on creation and never stored or returned again
        temporaryPassword,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw AppError.conflict("Restaurant slug or owner email already exists");
      }
      throw error;
    }
  }

  async listRestaurants(
    callerUser: AccessTokenPayload,
    query: ListRestaurantsQuery
  ): Promise<{ restaurants: unknown[]; meta: PaginationMeta }> {
    this.assertSuperAdmin(callerUser);

    const { page, pageSize, skip, take } = parsePagination({
      page: query.page,
      pageSize: query.pageSize || 20,
    });

    const [rows, total] = await this.adminRepo.findManyRestaurants({
      search: query.search,
      isActive: query.is_active,
      skip,
      take,
    });

    const restaurants = rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      currency: row.currency,
      timezone: row.timezone,
      default_language: row.default_language,
      is_active: row.is_active,
      created_at: row.created_at,
      updated_at: row.updated_at,
      whatsapp_connected: Boolean(row.whatsapp),
      phone_number_id: row.whatsapp?.phone_number_id ?? null,
      owner: row.users[0] ?? null,
    }));

    return {
      restaurants,
      meta: buildPaginationMeta(page, pageSize, total),
    };
  }

  async setRestaurantActiveStatus(
    callerUser: AccessTokenPayload,
    restaurantId: string,
    isActive: boolean
  ) {
    this.assertSuperAdmin(callerUser);

    const updated = await this.adminRepo.updateRestaurantActiveStatus(restaurantId, isActive);

    try {
      await Promise.all([
        CacheService.del(`cache:settings:${restaurantId}`),
        CacheService.del(`cache:menu:bot:${restaurantId}`),
      ]);
    } catch (err) {
      logger.warn(
        { error: sanitizeErrorForLog(err), restaurantId },
        "Failed to clear hotel cache after status change (non-fatal)"
      );
    }

    try {
      const settings = await this.adminRepo.findRestaurantById(restaurantId);
      if (settings) {
        await upsertHotelDailySummarySchedule(
          settings.id,
          settings.timezone,
          isActive
        );
      }
    } catch (err) {
      logger.warn(
        { error: sanitizeErrorForLog(err), restaurantId },
        "Failed to update daily summary schedule after hotel status change (non-fatal)"
      );
    }

    return updated;
  }
}

export const adminService = new AdminService();
