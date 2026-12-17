import zlib from "zlib";
import bcrypt from "bcrypt";
import { OrderStatus, OrderType, Role } from "@prisma/client";
import { systemPrisma } from "../config/prisma";
import { generateTemporaryPassword } from "../services/admin.service";
import { CacheService } from "../services/cache.service";
import { storageProvider } from "../storage/localStorageProvider";
import {
  buildDemoOrderSpecs,
  DEMO_CATEGORIES,
  DEMO_CUSTOMERS,
  DEMO_ITEMS,
} from "./demoMenuData";

export const DEMO_HOTEL_SLUG = "demo-restaurant";
export const DEMO_DEFAULT_NAME = "Demo Restaurant";
export const DEMO_TIMEZONE = "Asia/Karachi";
export const DEMO_CURRENCY = "PKR";
export const DEMO_DELIVERY_FEE = 15000; // Rs 150.00
export const DEMO_MINIMUM_ORDER = 50000; // Rs 500.00

export interface DemoUserCredential {
  role: "owner" | "manager" | "chef" | "rider";
  name: string;
  email: string;
  password: string;
}

export interface CreateDemoResult {
  restaurantId: string;
  name: string;
  slug: string;
  categoriesCount: number;
  itemsCount: number;
  ordersCount: number;
  customersCount: number;
  credentials: DemoUserCredential[];
}

export interface ResetDemoTodayResult {
  restaurantId: string;
  restaurantName: string;
  slug: string;
  deletedOrdersCount: number;
  remainingOrdersCount: number;
  resetConversationsCount: number;
}

export function isFakeDemoPhone(phone: string): boolean {
  return /^\+000555\d{4}$/.test(phone);
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const lookup = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(
    lookup("year"),
    lookup("month") - 1,
    lookup("day"),
    lookup("hour"),
    lookup("minute"),
    lookup("second")
  );
  return asUtc - date.getTime();
}

export function getHotelTodayStart(timeZone: string, now: Date = new Date()): Date {
  const offset = getTimeZoneOffsetMs(now, timeZone);
  const localWallClock = new Date(now.getTime() + offset);
  const localMidnightUtc = Date.UTC(
    localWallClock.getUTCFullYear(),
    localWallClock.getUTCMonth(),
    localWallClock.getUTCDate(),
    0,
    0,
    0,
    0
  );
  return new Date(localMidnightUtc - offset);
}

export function buildDemoOrderTimestamp(
  daysAgo: number,
  hourOfDay: number,
  minuteOfHour: number,
  timeZone: string,
  now: Date = new Date()
): Date {
  const todayStart = getHotelTodayStart(timeZone, now);
  const offset = getTimeZoneOffsetMs(todayStart, timeZone);
  const todayWall = new Date(todayStart.getTime() + offset);

  const targetWallUtc = Date.UTC(
    todayWall.getUTCFullYear(),
    todayWall.getUTCMonth(),
    todayWall.getUTCDate() - daysAgo,
    hourOfDay,
    minuteOfHour,
    0,
    0
  );

  const candidate = new Date(targetWallUtc - offset);
  if (daysAgo === 0 && candidate.getTime() > now.getTime()) {
    return new Date(Math.max(todayStart.getTime() + 60_000, now.getTime() - (minuteOfHour + 5) * 60_000));
  }
  return candidate;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a neutral 240x160 receipt-style placeholder PNG locally (zero external images).
 */
export function buildDemoReceiptPng(): Buffer {
  const width = 240;
  const height = 160;
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      const isBorder = x < 8 || x >= width - 8 || y < 8 || y >= height - 8;
      const isHeader = y >= 8 && y < 38 && !isBorder;
      const isAccentRule = y >= 38 && y < 41 && !isBorder;
      const isTextLine =
        !isBorder &&
        x >= 24 &&
        x < width - 24 &&
        ((y >= 56 && y < 62) ||
          (y >= 74 && y < 80 && x < 170) ||
          (y >= 92 && y < 98 && x < 195) ||
          (y >= 116 && y < 124 && x < 140));

      if (isBorder) {
        // Soft White #F7F7F7
        raw[px] = 247; raw[px + 1] = 247; raw[px + 2] = 247; raw[px + 3] = 255;
      } else if (isHeader) {
        // Midnight Blue #10202D
        raw[px] = 16; raw[px + 1] = 32; raw[px + 2] = 45; raw[px + 3] = 255;
      } else if (isAccentRule) {
        // Muted Gold #C7A667
        raw[px] = 199; raw[px + 1] = 166; raw[px + 2] = 103; raw[px + 3] = 255;
      } else if (isTextLine) {
        // Slate Text #4A5865
        raw[px] = 74; raw[px + 1] = 88; raw[px + 2] = 101; raw[px + 3] = 255;
      } else {
        // White #FFFFFF
        raw[px] = 255; raw[px + 1] = 255; raw[px + 2] = 255; raw[px + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function invalidateDemoCaches(restaurantId: string): Promise<void> {
  await Promise.all([
    CacheService.del(`cache:menu:${restaurantId}`),
    CacheService.del(`cache:settings:${restaurantId}`),
    CacheService.delPattern(`cache:analytics:${restaurantId}:*`),
    CacheService.del(`cache:bot:menu:${restaurantId}`),
    CacheService.del(`cache:bot:settings:${restaurantId}`),
  ]);
}

async function deleteExistingDemoRestaurant(restaurantId: string): Promise<void> {
  const proofs = await systemPrisma.paymentProof.findMany({
    where: { restaurant_id: restaurantId },
    select: { storage_key: true },
  });
  for (const proof of proofs) {
    await storageProvider
      .deletePaymentProof({ restaurantId, storageKey: proof.storage_key })
      .catch(() => false);
  }

  await systemPrisma.$transaction(async (tx) => {
    await tx.paymentProof.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.orderEvent.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.orderItem.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.order.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.message.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.conversation.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.customer.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.menuTranslation.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.menuItem.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.menuCategory.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.restaurantWhatsapp.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.notificationSetting.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.pushSubscription.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.refreshToken.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.user.deleteMany({ where: { restaurant_id: restaurantId } });
    await tx.restaurant.delete({ where: { id: restaurantId } });
  });

  await invalidateDemoCaches(restaurantId);
}

/**
 * Idempotently creates or resets ONLY the hotel with slug `demo-restaurant`.
 */
export async function createOrResetDemoHotel(
  hotelNameInput?: string
): Promise<CreateDemoResult> {
  const restaurantName = (hotelNameInput || "").trim() || DEMO_DEFAULT_NAME;

  const existing = await systemPrisma.restaurant.findUnique({
    where: { slug: DEMO_HOTEL_SLUG },
    select: { id: true },
  });
  if (existing) {
    await deleteExistingDemoRestaurant(existing.id);
  }

  const staffSpecs: Array<{
    role: "owner" | "manager" | "chef" | "rider";
    prismaRole: Role;
    name: string;
    email: string;
    language: "en" | "ur-Latn";
    emailOnNewOrder: boolean;
    dailySummary: boolean;
  }> = [
    {
      role: "owner",
      prismaRole: Role.owner,
      name: "Tariq Mehmood",
      email: "owner@demo-restaurant.local",
      language: "en",
      emailOnNewOrder: true,
      dailySummary: true,
    },
    {
      role: "manager",
      prismaRole: Role.manager,
      name: "Ayesha Khan",
      email: "manager@demo-restaurant.local",
      language: "en",
      emailOnNewOrder: true,
      dailySummary: false,
    },
    {
      role: "chef",
      prismaRole: Role.chef,
      name: "Bilal Ahmed",
      email: "chef@demo-restaurant.local",
      language: "ur-Latn",
      emailOnNewOrder: false,
      dailySummary: false,
    },
    {
      role: "rider",
      prismaRole: Role.rider,
      name: "Usman Ali",
      email: "rider@demo-restaurant.local",
      language: "ur-Latn",
      emailOnNewOrder: false,
      dailySummary: false,
    },
  ];

  const credentials: DemoUserCredential[] = [];
  const hashedStaff = await Promise.all(
    staffSpecs.map(async (spec) => {
      const password = generateTemporaryPassword();
      const passwordHash = await bcrypt.hash(password, 10);
      credentials.push({
        role: spec.role,
        name: spec.name,
        email: spec.email,
        password,
      });
      return { ...spec, passwordHash };
    })
  );

  // Also ensure no stale user outside demo hotel holds demo-restaurant.local emails
  await systemPrisma.user.deleteMany({
    where: {
      email: { in: staffSpecs.map((s) => s.email) },
    },
  });

  const orderSpecs = buildDemoOrderSpecs();
  const now = new Date();

  const created = await systemPrisma.$transaction(async (tx) => {
    const restaurant = await tx.restaurant.create({
      data: {
        name: restaurantName,
        slug: DEMO_HOTEL_SLUG,
        timezone: DEMO_TIMEZONE,
        currency: DEMO_CURRENCY,
        default_language: "en",
        open_hours: {
          monday: { open: "11:00", close: "23:30" },
          tuesday: { open: "11:00", close: "23:30" },
          wednesday: { open: "11:00", close: "23:30" },
          thursday: { open: "11:00", close: "23:30" },
          friday: { open: "14:00", close: "23:59" },
          saturday: { open: "11:00", close: "23:59" },
          sunday: { open: "11:00", close: "23:30" },
        },
        delivery_fee: DEMO_DELIVERY_FEE,
        minimum_order: DEMO_MINIMUM_ORDER,
        delivery_area: "Gulberg, Model Town, DHA Phases 1-5, Johar Town (within 10 km)",
        payment_account:
          "JazzCash / Meezan Bank: 0300-0000555 | IBAN PK00MEZN0000000000000555 (" +
          restaurantName +
          ")",
        payment_instructions:
          "Transfer the total to JazzCash or Meezan Bank above and send a screenshot here.",
        bot_welcome_en: `Welcome to ${restaurantName}! How can we help with your order today?`,
        bot_welcome_ar: `مرحباً بكم في ${restaurantName}! كيف يمكننا مساعدتكم في طلبكم اليوم؟`,
        bot_welcome_ur: `${restaurantName} mein khushamdeed! Aaj hum aap ke order mein kya madad kar saktay hain?`,
        bot_payment_en: `Please transfer the total to JazzCash / Meezan Bank 0300-0000555 (${restaurantName}) and send the screenshot here.`,
        bot_payment_ar: `يرجى تحويل المبلغ إلى JazzCash / Meezan Bank 0300-0000555 (${restaurantName}) وإرسال لقطة الشاشة هنا.`,
        bot_payment_ur: `Barah-e-karam raqam JazzCash / Meezan Bank 0300-0000555 (${restaurantName}) par bhejen aur screenshot yahan share karein.`,
        email_notifications: true,
        daily_summary_email: true,
        push_notifications: true,
        sound_notifications: true,
        notification_email: "owner@demo-restaurant.local",
        is_active: true,
      },
    });

    const userByRole: Record<string, string> = {};
    for (const staff of hashedStaff) {
      const user = await tx.user.create({
        data: {
          restaurant_id: restaurant.id,
          name: staff.name,
          email: staff.email,
          password_hash: staff.passwordHash,
          role: staff.prismaRole,
          language: staff.language,
          is_active: true,
          must_change_password: false,
        },
      });
      userByRole[staff.role] = user.id;

      await tx.notificationSetting.create({
        data: {
          restaurant_id: restaurant.id,
          user_id: user.id,
          email_on_new_order: staff.emailOnNewOrder,
          daily_summary: staff.dailySummary,
          push_enabled: staff.role === "owner" || staff.role === "manager",
        },
      });
    }

    const categoryIdsByKey = new Map<string, string>();
    for (const cat of DEMO_CATEGORIES) {
      const createdCat = await tx.menuCategory.create({
        data: {
          restaurant_id: restaurant.id,
          sort_order: cat.sort_order,
        },
      });
      categoryIdsByKey.set(cat.key, createdCat.id);

      for (const [lang, trans] of Object.entries(cat.translations)) {
        await tx.menuTranslation.create({
          data: {
            restaurant_id: restaurant.id,
            entity_type: "category",
            entity_id: createdCat.id,
            language: lang,
            name: trans.name,
            description: trans.desc,
            aliases: trans.aliases,
          },
        });
      }
    }

    const createdItems: Array<{ id: string; name: string; price: number }> = [];
    for (const item of DEMO_ITEMS) {
      const categoryId = categoryIdsByKey.get(item.categoryKey);
      if (!categoryId) {
        throw new Error(`Unknown demo category key: ${item.categoryKey}`);
      }
      const createdItem = await tx.menuItem.create({
        data: {
          restaurant_id: restaurant.id,
          category_id: categoryId,
          price: item.price,
          image_url: null,
          is_available: true,
          sort_order: item.sort_order,
        },
      });
      createdItems.push({
        id: createdItem.id,
        name: item.translations.en.name,
        price: createdItem.price,
      });

      for (const [lang, trans] of Object.entries(item.translations)) {
        await tx.menuTranslation.create({
          data: {
            restaurant_id: restaurant.id,
            entity_type: "item",
            entity_id: createdItem.id,
            language: lang,
            name: trans.name,
            description: trans.desc,
            aliases: trans.aliases,
          },
        });
      }
    }

    const createdCustomers: Array<{ id: string; last_address: string }> = [];
    for (const cust of DEMO_CUSTOMERS) {
      if (!isFakeDemoPhone(cust.phone)) {
        throw new Error(`Demo customer phone must use reserved +000555xxxx range: ${cust.phone}`);
      }
      const createdCust = await tx.customer.create({
        data: {
          restaurant_id: restaurant.id,
          phone: cust.phone,
          name: cust.name,
          language: cust.language,
          last_address: cust.last_address,
          last_inbound_at: new Date(now.getTime() - 2 * 60 * 60 * 1000),
        },
      });
      createdCustomers.push({ id: createdCust.id, last_address: cust.last_address });
    }

    return {
      restaurant,
      userByRole,
      createdItems,
      createdCustomers,
    };
  });

  // Save one neutral placeholder receipt PNG locally so clicking "View screenshot" works
  const storedProof = await storageProvider.savePaymentProof({
    restaurantId: created.restaurant.id,
    buffer: buildDemoReceiptPng(),
    mimeType: "image/png",
  });

  await systemPrisma.$transaction(async (tx) => {
    for (const spec of orderSpecs) {
      const customer = created.createdCustomers[spec.customerIndex];
      const orderCreatedAt = buildDemoOrderTimestamp(
        spec.daysAgo,
        spec.hourOfDay,
        spec.minuteOfHour,
        DEMO_TIMEZONE,
        now
      );

      let subtotal = 0;
      const itemsToCreate = spec.items.map((entry) => {
        const menuItem = created.createdItems[entry.itemIndex];
        subtotal += menuItem.price * entry.qty;
        return {
          restaurant_id: created.restaurant.id,
          menu_item_id: menuItem.id,
          name_snapshot: menuItem.name,
          price_snapshot: menuItem.price,
          qty: entry.qty,
        };
      });

      const deliveryFee = spec.type === OrderType.delivery ? DEMO_DELIVERY_FEE : 0;
      const total = subtotal + deliveryFee;

      const order = await tx.order.create({
        data: {
          restaurant_id: created.restaurant.id,
          customer_id: customer.id,
          number: spec.num,
          type: spec.type,
          status: spec.status,
          payment_method: spec.payment_method,
          payment_status: spec.payment_status,
          subtotal,
          delivery_fee: deliveryFee,
          total,
          address: spec.type === OrderType.delivery ? customer.last_address : null,
          created_at: orderCreatedAt,
          updated_at: orderCreatedAt,
          items: { create: itemsToCreate },
        },
      });

      if (spec.hasProof) {
        await tx.paymentProof.create({
          data: {
            restaurant_id: created.restaurant.id,
            order_id: order.id,
            storage_key: storedProof.storageKey,
            status: "active",
            created_at: new Date(orderCreatedAt.getTime() + 90_000),
          },
        });
      }

      const events: Array<{
        status: OrderStatus;
        byUserId: string | null;
        note: string;
        minsDelta: number;
      }> = [
        {
          status: OrderStatus.PENDING,
          byUserId: null,
          note: "Order placed via WhatsApp bot",
          minsDelta: 0,
        },
      ];

      const progressedStatuses = new Set<OrderStatus>([
        OrderStatus.ACCEPTED,
        OrderStatus.PREPARING,
        OrderStatus.READY,
        OrderStatus.OUT_FOR_DELIVERY,
        OrderStatus.DELIVERED,
        OrderStatus.COMPLETED,
      ]);

      if (progressedStatuses.has(spec.status)) {
        events.push({
          status: OrderStatus.ACCEPTED,
          byUserId: created.userByRole.manager,
          note: "Order accepted",
          minsDelta: 3,
        });
      }
      if (
        spec.status === OrderStatus.PREPARING ||
        spec.status === OrderStatus.READY ||
        spec.status === OrderStatus.OUT_FOR_DELIVERY ||
        spec.status === OrderStatus.DELIVERED ||
        spec.status === OrderStatus.COMPLETED
      ) {
        events.push({
          status: OrderStatus.PREPARING,
          byUserId: created.userByRole.chef,
          note: "Kitchen started preparing",
          minsDelta: 8,
        });
      }
      if (
        spec.status === OrderStatus.READY ||
        spec.status === OrderStatus.OUT_FOR_DELIVERY ||
        spec.status === OrderStatus.DELIVERED ||
        spec.status === OrderStatus.COMPLETED
      ) {
        events.push({
          status: OrderStatus.READY,
          byUserId: created.userByRole.chef,
          note: "Marked ready by kitchen",
          minsDelta: 22,
        });
      }
      if (
        spec.status === OrderStatus.OUT_FOR_DELIVERY ||
        spec.status === OrderStatus.DELIVERED
      ) {
        events.push({
          status: OrderStatus.OUT_FOR_DELIVERY,
          byUserId: created.userByRole.rider,
          note: "Rider out for delivery",
          minsDelta: 28,
        });
      }
      if (spec.status === OrderStatus.DELIVERED) {
        events.push({
          status: OrderStatus.DELIVERED,
          byUserId: created.userByRole.rider,
          note: "Delivered to customer",
          minsDelta: 45,
        });
      }
      if (spec.status === OrderStatus.COMPLETED) {
        events.push({
          status: OrderStatus.COMPLETED,
          byUserId: created.userByRole.manager,
          note: "Dine-in order completed",
          minsDelta: 35,
        });
      }
      if (spec.status === OrderStatus.CANCELLED) {
        events.push({
          status: OrderStatus.CANCELLED,
          byUserId: created.userByRole.manager,
          note: "Cancelled by customer",
          minsDelta: 6,
        });
      }
      if (spec.status === OrderStatus.REJECTED) {
        events.push({
          status: OrderStatus.REJECTED,
          byUserId: created.userByRole.manager,
          note: "Payment not received in bank app",
          minsDelta: 7,
        });
      }

      for (const ev of events) {
        await tx.orderEvent.create({
          data: {
            restaurant_id: created.restaurant.id,
            order_id: order.id,
            status: ev.status,
            by_user_id: ev.byUserId,
            note: ev.note,
            customer_notified: true,
            created_at: new Date(orderCreatedAt.getTime() + ev.minsDelta * 60_000),
          },
        });
      }
    }
  });

  await invalidateDemoCaches(created.restaurant.id);

  return {
    restaurantId: created.restaurant.id,
    name: created.restaurant.name,
    slug: created.restaurant.slug,
    categoriesCount: DEMO_CATEGORIES.length,
    itemsCount: DEMO_ITEMS.length,
    ordersCount: orderSpecs.length,
    customersCount: DEMO_CUSTOMERS.length,
    credentials,
  };
}

/**
 * Clears ONLY today's orders for the demo hotel (`slug = 'demo-restaurant'`).
 * Refuses to run against any other hotel slug.
 */
export async function resetTodayDemoOrders(options: {
  targetSlug?: string;
  now?: Date;
} = {}): Promise<ResetDemoTodayResult> {
  const requestedSlug = (options.targetSlug ?? DEMO_HOTEL_SLUG).trim().toLowerCase();
  if (requestedSlug !== DEMO_HOTEL_SLUG) {
    throw new Error(
      `Refusing to reset orders: demo:reset-today only runs on '${DEMO_HOTEL_SLUG}' (received '${requestedSlug}').`
    );
  }

  const restaurant = await systemPrisma.restaurant.findUnique({
    where: { slug: DEMO_HOTEL_SLUG },
    select: { id: true, name: true, slug: true, timezone: true },
  });

  if (!restaurant || restaurant.slug !== DEMO_HOTEL_SLUG) {
    throw new Error(
      `Demo hotel '${DEMO_HOTEL_SLUG}' not found. Run 'pnpm --filter @app/api demo:create' first.`
    );
  }

  const todayStart = getHotelTodayStart(restaurant.timezone || DEMO_TIMEZONE, options.now);

  const outcome = await systemPrisma.$transaction(async (tx) => {
    const todaysOrders = await tx.order.findMany({
      where: {
        restaurant_id: restaurant.id,
        created_at: { gte: todayStart },
      },
      select: { id: true },
    });
    const orderIds = todaysOrders.map((o) => o.id);

    if (orderIds.length > 0) {
      await tx.paymentProof.deleteMany({
        where: {
          restaurant_id: restaurant.id,
          order_id: { in: orderIds },
        },
      });
      await tx.orderEvent.deleteMany({
        where: {
          restaurant_id: restaurant.id,
          order_id: { in: orderIds },
        },
      });
      await tx.orderItem.deleteMany({
        where: {
          restaurant_id: restaurant.id,
          order_id: { in: orderIds },
        },
      });
      await tx.order.deleteMany({
        where: {
          restaurant_id: restaurant.id,
          id: { in: orderIds },
        },
      });
    }

    const resetConvs = await tx.conversation.updateMany({
      where: { restaurant_id: restaurant.id },
      data: {
        state: "START",
        cart_json: {},
        context_json: {},
        human_until: null,
      },
    });

    const remainingOrdersCount = await tx.order.count({
      where: { restaurant_id: restaurant.id },
    });

    return {
      deletedOrdersCount: orderIds.length,
      remainingOrdersCount,
      resetConversationsCount: resetConvs.count,
    };
  });

  await invalidateDemoCaches(restaurant.id);

  return {
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    slug: restaurant.slug,
    ...outcome,
  };
}
