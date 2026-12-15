import { prisma } from "../config/prisma";
import { User } from "@prisma/client";

export type UserWithRestaurantSummary = User & {
  restaurant: {
    id: string;
    name: string;
    sound_notifications: boolean;
    is_active: boolean;
  } | null;
};

export class UserRepository {
  async findByEmail(email: string): Promise<UserWithRestaurantSummary | null> {
    return prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            sound_notifications: true,
            is_active: true,
          },
        },
      },
    });
  }

  async findById(id: string): Promise<UserWithRestaurantSummary | null> {
    return prisma.user.findUnique({
      where: { id },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            sound_notifications: true,
            is_active: true,
          },
        },
      },
    });
  }

  async updateLanguage(id: string, language: string): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { language },
    });
  }

  async updatePasswordAndRevokeOtherSessions(
    id: string,
    passwordHash: string,
    keepTokenHash?: string
  ): Promise<User> {
    return prisma.$transaction(async (tx) => {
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
}

export const userRepository = new UserRepository();
