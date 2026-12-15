import { Prisma, PrismaClient, User } from "@prisma/client";
import { prisma, withCrossTenantSystemDb } from "../config/prisma";

export type UserWithRestaurantSummary = User & {
  restaurant: {
    id: string;
    name: string;
    sound_notifications: boolean;
    is_active: boolean;
  } | null;
};

const userWithRestaurantInclude = {
  restaurant: {
    select: {
      id: true,
      name: true,
      sound_notifications: true,
      is_active: true,
    },
  },
} satisfies Prisma.UserInclude;

export class UserRepository {
  /** Pre-tenant login and super_admin email uniqueness lookup (cross-tenant system DB). */
  async findByEmail(email: string): Promise<UserWithRestaurantSummary | null> {
    return withCrossTenantSystemDb((db) =>
      db.user.findUnique({
        where: { email: email.toLowerCase().trim() },
        include: userWithRestaurantInclude,
      })
    );
  }

  /** Tenant-enforced lookup (requires active app.restaurant_id RLS context). */
  async findById(id: string): Promise<UserWithRestaurantSummary | null> {
    return prisma.user.findUnique({
      where: { id },
      include: userWithRestaurantInclude,
    });
  }

  /** Explicit cross-tenant lookup for refresh-token validation and super_admin self-profile. */
  async findByIdForSystemAuth(id: string): Promise<UserWithRestaurantSummary | null> {
    return withCrossTenantSystemDb((db) =>
      db.user.findUnique({
        where: { id },
        include: userWithRestaurantInclude,
      })
    );
  }

  async updateLanguage(id: string, language: string): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { language },
    });
  }

  async updateLanguageForSuperAdmin(id: string, language: string): Promise<User> {
    return withCrossTenantSystemDb((db) =>
      db.user.update({
        where: { id },
        data: { language },
      })
    );
  }

  private async runPasswordAndSessionUpdate(
    db: PrismaClient,
    id: string,
    passwordHash: string,
    keepTokenHash?: string
  ): Promise<User> {
    return db.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: {
          password_hash: passwordHash,
          must_change_password: false,
        },
      });

      await tx.refreshToken.updateMany({
        where: {
          user_id: id,
          revoked_at: null,
          ...(keepTokenHash ? { token_hash: { not: keepTokenHash } } : {}),
        },
        data: {
          revoked_at: new Date(),
        },
      });

      return updated;
    });
  }

  async updatePasswordAndRevokeOtherSessions(
    id: string,
    passwordHash: string,
    keepTokenHash?: string
  ): Promise<User> {
    return this.runPasswordAndSessionUpdate(prisma, id, passwordHash, keepTokenHash);
  }

  async updatePasswordForSuperAdmin(
    id: string,
    passwordHash: string,
    keepTokenHash?: string
  ): Promise<User> {
    return withCrossTenantSystemDb((db) =>
      this.runPasswordAndSessionUpdate(db, id, passwordHash, keepTokenHash)
    );
  }
}

export const userRepository = new UserRepository();
