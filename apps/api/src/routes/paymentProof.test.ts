import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import fs from "fs/promises";
import path from "path";
import app from "../app";
import { systemPrisma as prisma } from "../config/prisma";
import { storageProvider } from "../storage/localStorageProvider";
import { FIXTURE_HOTEL_A, FIXTURE_HOTEL_B, tokensA, tokensB } from "../test/multiTenantFixture";
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus } from "@prisma/client";

describe("GET /api/v1/orders/:id/payment-proof (Tenant Isolation & RBAC)", () => {
  const ORDER_WITH_PROOF_A = "11111111-1111-4000-8000-000000000091";
  const ORDER_WITH_PROOF_B = "22222222-2222-4000-8000-000000000091";
  const SAMPLE_PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 42, 43, 44]);
  const SAMPLE_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "utf8");
  const createdStorageKeys: Array<{ restaurantId: string; storageKey: string }> = [];

  beforeAll(async () => {
    const storedA = await storageProvider.savePaymentProof({
      restaurantId: FIXTURE_HOTEL_A.id,
      buffer: SAMPLE_PNG_BYTES,
      mimeType: "image/png",
    });
    createdStorageKeys.push({ restaurantId: FIXTURE_HOTEL_A.id, storageKey: storedA.storageKey });

    const storedB = await storageProvider.savePaymentProof({
      restaurantId: FIXTURE_HOTEL_B.id,
      buffer: SAMPLE_PDF_BYTES,
      mimeType: "application/pdf",
    });
    createdStorageKeys.push({ restaurantId: FIXTURE_HOTEL_B.id, storageKey: storedB.storageKey });

    await prisma.order.upsert({
      where: { id: ORDER_WITH_PROOF_A },
      create: {
        id: ORDER_WITH_PROOF_A,
        restaurant_id: FIXTURE_HOTEL_A.id,
        customer_id: FIXTURE_HOTEL_A.customer.id,
        number: "1991",
        type: OrderType.delivery,
        status: OrderStatus.PENDING,
        payment_method: PaymentMethod.online,
        payment_status: PaymentStatus.pending_check,
        subtotal: 45000,
        delivery_fee: 15000,
        total: 60000,
        address: "Alpha Street 1",
        payment_proofs: {
          create: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            storage_key: storedA.storageKey,
          },
        },
      },
      update: {},
    });

    await prisma.order.upsert({
      where: { id: ORDER_WITH_PROOF_B },
      create: {
        id: ORDER_WITH_PROOF_B,
        restaurant_id: FIXTURE_HOTEL_B.id,
        customer_id: FIXTURE_HOTEL_B.customer.id,
        number: "2991",
        type: OrderType.delivery,
        status: OrderStatus.PENDING,
        payment_method: PaymentMethod.online,
        payment_status: PaymentStatus.pending_check,
        subtotal: 85000,
        delivery_fee: 20000,
        total: 105000,
        address: "Beta Street 2",
        payment_proofs: {
          create: {
            restaurant_id: FIXTURE_HOTEL_B.id,
            storage_key: storedB.storageKey,
          },
        },
      },
      update: {},
    });
  });

  afterAll(async () => {
    await prisma.paymentProof.deleteMany({
      where: { order_id: { in: [ORDER_WITH_PROOF_A, ORDER_WITH_PROOF_B] } },
    });
    await prisma.order.deleteMany({
      where: { id: { in: [ORDER_WITH_PROOF_A, ORDER_WITH_PROOF_B] } },
    });
    const baseDir = path.resolve(__dirname, "../../storage/payment-proofs");
    for (const item of createdStorageKeys) {
      await fs.rm(path.resolve(baseDir, item.storageKey), { force: true });
    }
  });

  it("streams the stored image proof with correct Content-Type for Owner and Manager of the same hotel", async () => {
    for (const token of [tokensA.owner, tokensA.manager]) {
      const res = await request(app)
        .get(`/api/v1/orders/${ORDER_WITH_PROOF_A}/payment-proof`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.headers["content-type"]).toBe("image/png");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
      expect(Buffer.compare(Buffer.from(res.body), SAMPLE_PNG_BYTES)).toBe(0);
    }

    // Hotel B PDF proof streams with application/pdf
    const resB = await request(app)
      .get(`/api/v1/orders/${ORDER_WITH_PROOF_B}/payment-proof`)
      .set("Authorization", `Bearer ${tokensB.owner}`)
      .expect(200);

    expect(resB.headers["content-type"]).toBe("application/pdf");
    expect(Buffer.compare(Buffer.from(resB.body), SAMPLE_PDF_BYTES)).toBe(0);
  });

  it("denies Chef and Rider with 403 FORBIDDEN", async () => {
    for (const token of [tokensA.chef, tokensA.rider]) {
      const res = await request(app)
        .get(`/api/v1/orders/${ORDER_WITH_PROOF_A}/payment-proof`)
        .set("Authorization", `Bearer ${token}`)
        .expect(403);

      expect(res.body.error.code).toBe("FORBIDDEN");
    }
  });

  it("rejects unauthenticated access with 401 UNAUTHENTICATED", async () => {
    await request(app)
      .get(`/api/v1/orders/${ORDER_WITH_PROOF_A}/payment-proof`)
      .expect(401);
  });

  it("enforces strict tenant isolation: Hotel A cannot read Hotel B's payment proof", async () => {
    const res = await request(app)
      .get(`/api/v1/orders/${ORDER_WITH_PROOF_B}/payment-proof`)
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .expect(404);

    expect(res.body.error.code).toBe("NOT_FOUND");

    // Storage provider also blocks cross-tenant or traversal keys directly
    const crossRead = await storageProvider.getPaymentProof({
      restaurantId: FIXTURE_HOTEL_A.id,
      storageKey: createdStorageKeys[1].storageKey,
    });
    expect(crossRead).toBeNull();

    const traversalRead = await storageProvider.getPaymentProof({
      restaurantId: FIXTURE_HOTEL_A.id,
      storageKey: `../${FIXTURE_HOTEL_B.id}/secret.png`,
    });
    expect(traversalRead).toBeNull();
  });
});
