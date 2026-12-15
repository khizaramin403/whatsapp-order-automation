import crypto from "crypto";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { Role } from "@prisma/client";
import app from "../app";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { adminRepository } from "../repositories/admin.repository";
import { userRepository } from "../repositories/user.repository";
import { whatsappRepository } from "../repositories/whatsapp.repository";
import { AdminService, adminService } from "../services/admin.service";
import { signWhatsappPayload } from "../whatsapp/signature";
import { encryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { handleInboundMessage } from "../bot/botRunner";
import * as whatsappQueue from "../queues/whatsapp.queue";
import { FIXTURE_HOTEL_A, tokensA } from "../test/multiTenantFixture";

function makeSuperAdminToken(): string {
  return jwt.sign(
    {
      userId: "00000000-0000-4000-8000-000000000010",
      restaurantId: null,
      role: Role.super_admin,
    },
    env.JWT_SECRET,
    { expiresIn: "15m" }
  );
}

function buildSignedWebhookRequest(phoneNumberId: string, bodyText: string) {
  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_admin_test",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "923000000000",
                phone_number_id: phoneNumberId,
              },
              contacts: [
                {
                  profile: { name: "Step61 Customer" },
                  wa_id: "923005551122",
                },
              ],
              messages: [
                {
                  from: "923005551122",
                  id: `wamid.s61.${Date.now()}.${crypto.randomUUID().slice(0, 8)}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body: bodyText },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(payload);
  const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);
  return { rawBody, signature };
}

describe("Step 6.1: Multi-hotel onboarding, deactivation, WhatsApp uniqueness & forced password change", () => {
  const superAdminToken = makeSuperAdminToken();
  const createdRestaurantIds: string[] = [];
  const createdUserEmails: string[] = [];
  const uniqueSuffix = Date.now().toString(36);

  beforeAll(async () => {
    // Ensure clean state
  });

  afterAll(async () => {
    if (createdUserEmails.length > 0) {
      await prisma.refreshToken.deleteMany({
        where: { user: { email: { in: createdUserEmails } } },
      });
    }
    if (createdRestaurantIds.length > 0) {
      await prisma.orderEvent.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.orderItem.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.paymentProof.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.order.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.message.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.conversation.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.customer.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.menuTranslation.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.menuItem.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.menuCategory.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.notificationSetting.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.restaurantWhatsapp.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.user.deleteMany({ where: { restaurant_id: { in: createdRestaurantIds } } });
      await prisma.restaurant.deleteMany({ where: { id: { in: createdRestaurantIds } } });
    }
    await whatsappQueue.closeWhatsappQueue();
  });

  it("rejects non-super_admin users (owner gets 403) on all admin endpoints", async () => {
    const postRes = await request(app)
      .post("/api/v1/admin/restaurants")
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .send({
        name: "Unauthorized Hotel",
        owner_name: "Bad Actor",
        owner_email: `unauth_${uniqueSuffix}@hotel.test`,
      });
    expect(postRes.status).toBe(403);
    expect(postRes.body.error.code).toBe("FORBIDDEN");

    const getRes = await request(app)
      .get("/api/v1/admin/restaurants")
      .set("Authorization", `Bearer ${tokensA.owner}`);
    expect(getRes.status).toBe(403);
    expect(getRes.body.error.code).toBe("FORBIDDEN");

    const patchRes = await request(app)
      .patch(`/api/v1/admin/restaurants/${FIXTURE_HOTEL_A.id}`)
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .send({ is_active: false });
    expect(patchRes.status).toBe(403);
    expect(patchRes.body.error.code).toBe("FORBIDDEN");
  });

  it("creates two hotels via POST /api/v1/admin/restaurants & shared service with completely separate data and one-time temp password", async () => {
    const ownerEmail1 = `owner_h1_${uniqueSuffix}@hotel.test`;
    const ownerEmail2 = `owner_h2_${uniqueSuffix}@hotel.test`;
    createdUserEmails.push(ownerEmail1, ownerEmail2);

    // Hotel 1 via HTTP endpoint
    const res1 = await request(app)
      .post("/api/v1/admin/restaurants")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: `Pearl Crest ${uniqueSuffix}`,
        slug: `pearl-crest-${uniqueSuffix}`,
        currency: "PKR",
        timezone: "Asia/Karachi",
        default_language: "en",
        owner_name: "Bilal Owner",
        owner_email: ownerEmail1,
      });

    expect(res1.status).toBe(201);
    const h1 = res1.body.data;
    createdRestaurantIds.push(h1.restaurant.id);

    expect(h1.restaurant.slug).toBe(`pearl-crest-${uniqueSuffix}`);
    expect(h1.restaurant.currency).toBe("PKR");
    expect(h1.restaurant.open_hours).toBeTruthy();
    expect(h1.owner.email).toBe(ownerEmail1);
    expect(h1.owner.must_change_password).toBe(true);
    expect(h1.notification_settings.email_on_new_order).toBe(true);
    expect(typeof h1.temporaryPassword).toBe("string");
    expect(h1.temporaryPassword.length).toBeGreaterThanOrEqual(12);
    expect(h1.owner.password_hash).toBeUndefined();

    // Hotel 2 via shared service (same code path as `hotel:create` script)
    const h2 = await adminService.createRestaurant({
      name: `Oasis Suites ${uniqueSuffix}`,
      owner_name: "Omar Owner",
      owner_email: ownerEmail2,
      timezone: "Asia/Dubai",
      currency: "AED",
    });
    createdRestaurantIds.push(h2.restaurant.id);
    expect(h2.restaurant.id).not.toBe(h1.restaurant.id);
    expect(h2.restaurant.currency).toBe("AED");
    expect(h2.owner.must_change_password).toBe(true);

    // GET /api/v1/admin/restaurants never returns passwords
    const listRes = await request(app)
      .get(`/api/v1/admin/restaurants?search=${encodeURIComponent(uniqueSuffix)}&page=1&pageSize=10`)
      .set("Authorization", `Bearer ${superAdminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.meta.total).toBeGreaterThanOrEqual(2);
    const listedStr = JSON.stringify(listRes.body.data);
    expect(listedStr).not.toContain(h1.temporaryPassword);
    expect(listedStr).not.toContain(h2.temporaryPassword);
    expect(listedStr).not.toContain("password_hash");

    // Log in as Hotel 2 owner and confirm orders & menu are completely empty and isolated from Hotel 1 & seeded demo hotel
    const login2 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail2, password: h2.temporaryPassword });
    expect(login2.status).toBe(200);
    expect(login2.body.data.user.must_change_password).toBe(true);
    const token2 = login2.body.data.accessToken;

    const orders2 = await request(app)
      .get("/api/v1/orders")
      .set("Authorization", `Bearer ${token2}`);
    expect(orders2.status).toBe(200);
    expect(orders2.body.data).toEqual([]);

    const menu2 = await request(app)
      .get("/api/v1/menu/categories")
      .set("Authorization", `Bearer ${token2}`);
    expect(menu2.status).toBe(200);
    expect(menu2.body.data).toEqual([]);
  }, 15_000);

  it("rolls back the entire onboarding transaction if creating the owner fails", async () => {
    const duplicateEmail = FIXTURE_HOTEL_A.users.owner.email;
    const rollbackSlug = `rollback-hotel-${uniqueSuffix}`;

    // Bypass service pre-check so the database constraint inside prisma.$transaction fails on tx.user.create
    const fakeUserRepo = {
      findByEmail: vi.fn(async () => null),
    } as unknown as typeof userRepository;
    const svc = new AdminService(adminRepository, fakeUserRepo);

    await expect(
      svc.createRestaurant({
        name: "Rollback Test Hotel",
        slug: rollbackSlug,
        owner_name: "Rollback Owner",
        owner_email: duplicateEmail,
      })
    ).rejects.toThrow();

    // Confirm the restaurant row was NOT committed
    const leftover = await prisma.restaurant.findUnique({ where: { slug: rollbackSlug } });
    expect(leftover).toBeNull();
  });

  it("prevents login and ignores WhatsApp bot messages when a hotel is deactivated, and restores on reactivation", async () => {
    const ownerEmail = `owner_deact_${uniqueSuffix}@hotel.test`;
    createdUserEmails.push(ownerEmail);

    const created = await adminService.createRestaurant({
      name: `Deactivate Test ${uniqueSuffix}`,
      owner_name: "Deact Owner",
      owner_email: ownerEmail,
    });
    const restaurantId = created.restaurant.id;
    createdRestaurantIds.push(restaurantId);

    const phoneNumberId = `pn_deact_${uniqueSuffix}`;
    await whatsappRepository.upsertWhatsappConnection({
      restaurantId,
      phoneNumberId,
      wabaId: `waba_${uniqueSuffix}`,
      accessTokenEnc: encryptWhatsappToken("EAA_test_token_deact"),
    });

    // Deactivate hotel
    const patchOff = await request(app)
      .patch(`/api/v1/admin/restaurants/${restaurantId}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ is_active: false });
    expect(patchOff.status).toBe(200);
    expect(patchOff.body.data.is_active).toBe(false);

    // Login fails with 403 FORBIDDEN
    const loginBlocked = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail, password: created.temporaryPassword });
    expect(loginBlocked.status).toBe(403);
    expect(loginBlocked.body.error.code).toBe("FORBIDDEN");

    // Webhook ignores messages for deactivated hotel
    const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
    const { rawBody, signature } = buildSignedWebhookRequest(phoneNumberId, "hi");
    const whRes = await request(app)
      .post("/api/v1/webhooks/whatsapp")
      .set("Content-Type", "application/json")
      .set("X-Hub-Signature-256", signature)
      .send(rawBody);
    expect(whRes.status).toBe(200);
    expect(enqueueSpy).not.toHaveBeenCalled();

    // Even if a bot worker job ran directly, botRunner skips inactive hotel
    const directBotRes = await handleInboundMessage({
      restaurantId,
      customerId: "00000000-0000-4000-8000-000000000999",
      messageId: "msg-inactive-check",
      waMessageId: "wamid.inactive",
      phoneNumberId,
      messageType: "text",
      body: "menu",
      receivedAt: new Date().toISOString(),
    });
    expect(directBotRes).toBeNull();
    enqueueSpy.mockRestore();

    // Reactivate hotel -> login works again
    const patchOn = await request(app)
      .patch(`/api/v1/admin/restaurants/${restaurantId}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ is_active: true });
    expect(patchOn.status).toBe(200);
    expect(patchOn.body.data.is_active).toBe(true);

    const loginRestored = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail, password: created.temporaryPassword });
    expect(loginRestored.status).toBe(200);
  }, 15_000);

  it("rejects connecting the same WhatsApp phone_number_id to two different hotels with a clear error", async () => {
    const emailA = `wa_dup_a_${uniqueSuffix}@hotel.test`;
    const emailB = `wa_dup_b_${uniqueSuffix}@hotel.test`;
    createdUserEmails.push(emailA, emailB);

    const hotelA = await adminService.createRestaurant({
      name: `WA Dup A ${uniqueSuffix}`,
      owner_name: "Owner A",
      owner_email: emailA,
    });
    const hotelB = await adminService.createRestaurant({
      name: `WA Dup B ${uniqueSuffix}`,
      owner_name: "Owner B",
      owner_email: emailB,
    });
    createdRestaurantIds.push(hotelA.restaurant.id, hotelB.restaurant.id);

    const sharedPhoneId = `shared_pn_${uniqueSuffix}`;
    await whatsappRepository.upsertWhatsappConnection({
      restaurantId: hotelA.restaurant.id,
      phoneNumberId: sharedPhoneId,
      wabaId: "waba_dup_1",
      accessTokenEnc: encryptWhatsappToken("EAA_token_a"),
    });

    await expect(
      whatsappRepository.upsertWhatsappConnection({
        restaurantId: hotelB.restaurant.id,
        phoneNumberId: sharedPhoneId,
        wabaId: "waba_dup_2",
        accessTokenEnc: encryptWhatsappToken("EAA_token_b"),
      })
    ).rejects.toThrow(/already connected to another hotel/i);

    // Same hotel updating its own token with the same phone_number_id succeeds
    const updatedOwn = await whatsappRepository.upsertWhatsappConnection({
      restaurantId: hotelA.restaurant.id,
      phoneNumberId: sharedPhoneId,
      wabaId: "waba_dup_1",
      accessTokenEnc: encryptWhatsappToken("EAA_token_a_rotated"),
    });
    expect(updatedOwn.restaurant_id).toBe(hotelA.restaurant.id);
  }, 15_000);

  it("forces password change on first login, clears must_change_password, and revokes all other sessions", async () => {
    const ownerEmail = `owner_pw_${uniqueSuffix}@hotel.test`;
    createdUserEmails.push(ownerEmail);

    const created = await adminService.createRestaurant({
      name: `Password Flow ${uniqueSuffix}`,
      owner_name: "PW Owner",
      owner_email: ownerEmail,
    });
    createdRestaurantIds.push(created.restaurant.id);

    // Session 1 (other device)
    const session1 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail, password: created.temporaryPassword });
    expect(session1.status).toBe(200);
    expect(session1.body.data.user.must_change_password).toBe(true);
    const cookie1 = session1.headers["set-cookie"][0].split(";")[0];

    // Session 2 (current browser)
    const session2 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail, password: created.temporaryPassword });
    expect(session2.status).toBe(200);
    const accessToken2 = session2.body.data.accessToken;
    const cookie2 = session2.headers["set-cookie"][0].split(";")[0];

    // Wrong current password rejected
    const badChange = await request(app)
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${accessToken2}`)
      .set("Cookie", [cookie2])
      .send({
        current_password: "WrongCurrentPassword!",
        new_password: "NewStrongPassword123!",
      });
    expect(badChange.status).toBe(400);

    // Valid password change clears flag and revokes session 1
    const goodChange = await request(app)
      .post("/api/v1/auth/change-password")
      .set("Authorization", `Bearer ${accessToken2}`)
      .set("Cookie", [cookie2])
      .send({
        current_password: created.temporaryPassword,
        new_password: "NewStrongPassword123!",
      });
    expect(goodChange.status).toBe(200);
    expect(goodChange.body.data.must_change_password).toBe(false);

    // Check current session (session 2) BEFORE presenting revoked session 1 (which triggers reuse detection)
    const refresh2 = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [cookie2]);
    expect(refresh2.status).toBe(200);

    // Session 1 refresh was revoked by changePassword
    const refresh1 = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [cookie1]);
    expect(refresh1.status).toBe(401);

    // Old temporary password no longer works
    const oldLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail, password: created.temporaryPassword });
    expect(oldLogin.status).toBe(401);

    // New password works and must_change_password is false
    const newLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ownerEmail, password: "NewStrongPassword123!" });
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.data.user.must_change_password).toBe(false);
  }, 15_000);
});
