import { prisma } from "../config/prisma";
import { User } from "@prisma/client";

export type UserWithRestaurantSummary = User & {
  restaurant: {
    id: string;
    name: string;
    sound_notifications: boolean;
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
}

export const userRepository = new UserRepository();
