import { describe, it, expect, vi } from "vitest";
import { Role } from "@prisma/client";
import {
  AdminService,
  generateTemporaryPassword,
  slugifyRestaurantName,
} from "./admin.service";
import type { AdminRepository } from "../repositories/admin.repository";
import type { UserRepository } from "../repositories/user.repository";
import { AuthService } from "./auth.service";
import type { TokenRepository } from "../repositories/token.repository";
import { handleInboundMessage } from "../bot/botRunner";
import type { BotRepository } from "../repositories/bot.repository";

describe("Step 6.1 Unit Tests (AdminService, AuthService, Bot deactivation)", () => {
  it("generates strong 14-char temporary passwords and clean URL slugs", () => {
    const pw1 = generateTemporaryPassword();
    const pw2 = generateTemporaryPassword();
    expect(pw1).toHaveLength(14);
    expect(pw2).toHaveLength(14);
    expect(pw1).not.toBe(pw2);
    expect(slugifyRestaurantName("Grand Pearl & Suites!")).toBe("grand-pearl-suites");
    expect(slugifyRestaurantName("   ")).toBe("hotel");
  });

  it("forbids non-super_admin users from calling AdminService methods", async () => {
    const svc = new AdminService({} as AdminRepository, {} as UserRepository);
    const ownerCaller = {
      userId: "u-1",
      restaurantId: "r-1",
      role: Role.owner,
    };

    await expect(
      svc.createRestaurant(
        { name: "Test", owner_name: "Owner", owner_email: "o@test.com" },
        ownerCaller
      )
    ).rejects.toMatchObject({ statusCode: 403, code: "FORBIDDEN" });

    await expect(svc.listRestaurants(ownerCaller, {})).rejects.toMatchObject({
      statusCode: 403,
      code: "FORBIDDEN",
    });

    await expect(svc.setRestaurantActiveStatus(ownerCaller, "r-1", false)).rejects.toMatchObject({
      statusCode: 403,
      code: "FORBIDDEN",
    });
  });

  it("creates restaurant + owner + defaults in one call and rejects duplicate email or invalid timezone", async () => {
    const createTxMock = vi.fn(async (input) => ({
      restaurant: {
        id: "r-new",
        name: input.name,
        slug: input.slug,
        currency: input.currency,
        timezone: input.timezone,
        default_language: input.defaultLanguage,
        is_active: true,
      },
      owner: {
        id: "u-new",
        restaurant_id: "r-new",
        name: input.ownerName,
        email: input.ownerEmail,
        role: Role.owner,
        must_change_password: true,
      },
      notificationSettings: {
        id: "ns-new",
        restaurant_id: "r-new",
        user_id: "u-new",
        email_on_new_order: true,
        daily_summary: false,
        push_enabled: true,
      },
    }));

    const fakeAdminRepo = {
      findBySlug: vi.fn(async () => null),
      createRestaurantWithOwnerAndDefaults: createTxMock,
    } as unknown as AdminRepository;

    const fakeUserRepo = {
      findByEmail: vi.fn(async () => null),
    } as unknown as UserRepository;

    const svc = new AdminService(fakeAdminRepo, fakeUserRepo);
    const res = await svc.createRestaurant({
      name: "Desert Rose Hotel",
      owner_name: "Zainab Ali",
      owner_email: "ZAINAB@DESERT.PK",
    });

    expect(res.restaurant.currency).toBe("PKR");
    expect(res.restaurant.slug).toBe("desert-rose-hotel");
    expect(res.owner.email).toBe("zainab@desert.pk");
    expect(res.owner.must_change_password).toBe(true);
    expect(res.temporaryPassword).toHaveLength(14);
    expect(createTxMock).toHaveBeenCalledTimes(1);

    await expect(
      svc.createRestaurant({
        name: "Bad TZ",
        owner_name: "A",
        owner_email: "a@b.com",
        timezone: "Mars/Olympus",
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION_ERROR" });
  });

  it("blocks login and refresh when user restaurant.is_active is false", async () => {
    const bcrypt = await import("bcrypt");
    const hash = await bcrypt.hash("Secret123!", 10);

    const fakeUserRepo = {
      findByEmail: vi.fn(async () => ({
        id: "u-1",
        restaurant_id: "r-1",
        name: "Owner",
        email: "owner@inactive.test",
        password_hash: hash,
        role: Role.owner,
        language: "en",
        avatar_key: null,
        is_active: true,
        must_change_password: false,
        restaurant: {
          id: "r-1",
          name: "Inactive Hotel",
          sound_notifications: true,
          is_active: false,
        },
      })),
      findById: vi.fn(async () => ({
        id: "u-1",
        restaurant_id: "r-1",
        name: "Owner",
        email: "owner@inactive.test",
        password_hash: hash,
        role: Role.owner,
        language: "en",
        avatar_key: null,
        is_active: true,
        must_change_password: false,
        restaurant: {
          id: "r-1",
          name: "Inactive Hotel",
          sound_notifications: true,
          is_active: false,
        },
      })),
      findByIdForSystemAuth: vi.fn(async () => ({
        id: "u-1",
        restaurant_id: "r-1",
        name: "Owner",
        email: "owner@inactive.test",
        password_hash: hash,
        role: Role.owner,
        language: "en",
        avatar_key: null,
        is_active: true,
        must_change_password: false,
        restaurant: {
          id: "r-1",
          name: "Inactive Hotel",
          sound_notifications: true,
          is_active: false,
        },
      })),
    } as unknown as UserRepository;

    const fakeTokenRepo = {
      findByTokenHash: vi.fn(async () => ({
        id: "tok-1",
        user_id: "u-1",
        revoked_at: null,
        expires_at: new Date(Date.now() + 60_000),
      })),
    } as unknown as TokenRepository;

    const authSvc = new AuthService(fakeUserRepo, fakeTokenRepo);

    await expect(authSvc.login("owner@inactive.test", "Secret123!")).rejects.toMatchObject({
      statusCode: 403,
      code: "FORBIDDEN",
    });

    await expect(authSvc.refresh("raw-token")).rejects.toMatchObject({
      statusCode: 401,
      code: "UNAUTHENTICATED",
    });
  });

  it("changePassword hashes new password, clears must_change_password, and preserves only current session token hash", async () => {
    const bcrypt = await import("bcrypt");
    const oldHash = await bcrypt.hash("TempPass123!", 10);
    const updateSpy = vi.fn(async () => ({ id: "u-1" }));

    const fakeUserRepo = {
      findById: vi.fn(async () => ({
        id: "u-1",
        restaurant_id: "r-1",
        name: "Owner",
        email: "owner@hotel.test",
        password_hash: oldHash,
        role: Role.owner,
        language: "en",
        avatar_key: null,
        is_active: true,
        must_change_password: true,
        restaurant: {
          id: "r-1",
          name: "Active Hotel",
          sound_notifications: true,
          is_active: true,
        },
      })),
      updatePasswordAndRevokeOtherSessions: updateSpy,
    } as unknown as UserRepository;

    const authSvc = new AuthService(fakeUserRepo, {} as TokenRepository);
    const result = await authSvc.changePassword(
      "u-1",
      "TempPass123!",
      "BrandNewPass123!",
      "current-cookie-token"
    );

    expect(result.must_change_password).toBe(false);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    const [calledUserId, calledHash, calledKeepHash] = updateSpy.mock.calls[0] as unknown as [
      string,
      string,
      string,
    ];
    expect(calledUserId).toBe("u-1");
    expect(await bcrypt.compare("BrandNewPass123!", calledHash)).toBe(true);
    expect(calledKeepHash).toBe(authSvc.hashRefreshToken("current-cookie-token"));
  });

  it("skips bot turn immediately when hotel.is_active is false", async () => {
    const dispatchSpy = vi.fn(async () => {});
    const fakeBotRepo = {
      findCustomerForBot: vi.fn(async () => ({
        id: "c-1",
        restaurant_id: "r-1",
        phone: "+923001112233",
        language: "en",
        last_address: null,
        last_inbound_at: new Date(),
      })),
      findConversationForBot: vi.fn(async () => null),
      getHotelSettingsForBot: vi.fn(async () => ({
        id: "r-1",
        name: "Paused Hotel",
        is_active: false,
        currency: "PKR",
        default_language: "en",
      })),
      getMenuForBot: vi.fn(async () => ({ categories: [], items: [] })),
    } as unknown as BotRepository;

    const res = await handleInboundMessage(
      {
        restaurantId: "r-1",
        customerId: "c-1",
        messageId: "m-1",
        waMessageId: "wamid-1",
        phoneNumberId: "pn-1",
        messageType: "text",
        body: "hi",
        receivedAt: new Date().toISOString(),
      },
      {
        botRepo: fakeBotRepo,
        dispatchAction: dispatchSpy,
      }
    );

    expect(res).toBeNull();
    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});
