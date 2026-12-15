import { withCrossTenantSystemDb } from "../config/prisma";
import { RefreshToken } from "@prisma/client";

/**
 * Refresh token persistence runs on the explicit cross-tenant system DB path because
 * refresh/logout/login cookies operate before a tenant JWT is present or for super_admin
 * (where restaurant_id is NULL).
 */
export class TokenRepository {
  async createToken(data: {
    userId: string;
    restaurantId: string | null;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<RefreshToken> {
    return withCrossTenantSystemDb((db) =>
      db.refreshToken.create({
        data: {
          user_id: data.userId,
          restaurant_id: data.restaurantId,
          token_hash: data.tokenHash,
          expires_at: data.expiresAt,
        },
      })
    );
  }

  async findByTokenHash(tokenHash: string): Promise<RefreshToken | null> {
    return withCrossTenantSystemDb((db) =>
      db.refreshToken.findUnique({
        where: { token_hash: tokenHash },
      })
    );
  }

  async revokeToken(id: string): Promise<RefreshToken> {
    return withCrossTenantSystemDb((db) =>
      db.refreshToken.update({
        where: { id },
        data: { revoked_at: new Date() },
      })
    );
  }

  async revokeAllUserTokens(userId: string): Promise<{ count: number }> {
    return withCrossTenantSystemDb((db) =>
      db.refreshToken.updateMany({
        where: { user_id: userId, revoked_at: null },
        data: { revoked_at: new Date() },
      })
    );
  }
}

export const tokenRepository = new TokenRepository();
