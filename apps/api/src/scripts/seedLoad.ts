import crypto from "crypto";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import pg from "pg";
import bcrypt from "bcrypt";

dotenv.config();

const REQUIRED_LOAD_DB_NAME = "whatsapp_orders_load";
const HOTELS_COUNT = 50;
const CUSTOMERS_PER_HOTEL = 300;
const AVG_ORDERS_PER_HOTEL = 20_000;
const BATCH_SIZE = 5_000;

export function assertSafeLoadDatabaseUrl(rawUrl: string | undefined): {
  connectionString: string;
  dbName: string;
} {
  if (!rawUrl || rawUrl.trim() === "") {
    throw new Error("DATABASE_URL is required and must point to the local load-test database.");
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run db:seed-load when NODE_ENV=production.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid DATABASE_URL format.");
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1") {
    throw new Error(
      `Refusing to run db:seed-load against non-local host '${host}'. Only localhost/127.0.0.1 is allowed.`
    );
  }

  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== REQUIRED_LOAD_DB_NAME) {
    throw new Error(
      `Refusing to run db:seed-load: DATABASE_URL database is '${dbName}', must be '${REQUIRED_LOAD_DB_NAME}'.`
    );
  }

  return { connectionString: rawUrl, dbName };
}

function makeUuid(prefixHex: string, index: number): string {
  return `${prefixHex.slice(0, 8)}-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

async function ensureLoadDatabaseAndSchema(connectionString: string): Promise<void> {
  const targetUrl = new URL(connectionString);
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";

  const adminClient = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await adminClient.connect();
    const res = await adminClient.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [REQUIRED_LOAD_DB_NAME]
    );
    if (res.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${REQUIRED_LOAD_DB_NAME}"`);
      console.log(`Created separate load-test database: ${REQUIRED_LOAD_DB_NAME}`);
    }
  } finally {
    await adminClient.end();
  }

  const client = new pg.Client({ connectionString: targetUrl.toString() });
  try {
    await client.connect();
    const tableCheck = await client.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'restaurants'"
    );
    if (tableCheck.rowCount === 0) {
      const migrationsDir = path.resolve(__dirname, "../../prisma/migrations");
      const migrationDirs = fs
        .readdirSync(migrationsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();

      for (const dir of migrationDirs) {
        const sqlPath = path.join(migrationsDir, dir, "migration.sql");
        if (fs.existsSync(sqlPath)) {
          const sql = fs.readFileSync(sqlPath, "utf-8");
          await client.query(sql);
        }
      }
      console.log(`Applied ${migrationDirs.length} Prisma migrations to ${REQUIRED_LOAD_DB_NAME}.`);
    }
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const { connectionString } = assertSafeLoadDatabaseUrl(process.env.DATABASE_URL);
  await ensureLoadDatabaseAndSchema(connectionString);

  const pool = new pg.Pool({ connectionString, max: 4 });
  const startMs = Date.now();

  try {
    console.log(
      `Seeding ${REQUIRED_LOAD_DB_NAME}: ${HOTELS_COUNT} hotels, ${CUSTOMERS_PER_HOTEL} customers/hotel, ~${AVG_ORDERS_PER_HOTEL} orders/hotel (~1,000,000 orders)...`
    );

    // Clear existing load data in dependency order (safe because we verified dbName === whatsapp_orders_load)
    await pool.query(
      `TRUNCATE TABLE payment_proofs, order_events, order_items, orders, messages, conversations, customers, menu_translations, menu_items, menu_categories, notification_settings, push_subscriptions, refresh_tokens, restaurant_whatsapp, users, restaurants CASCADE`
    );

    const passwordHash = await bcrypt.hash("LoadTest123!", 10);
    const nowMs = Date.now();
    const twelveMonthsMs = 365 * 24 * 60 * 60 * 1000;

    const statuses = [
      "PENDING",
      "ACCEPTED",
      "PREPARING",
      "READY",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
      "COMPLETED",
      "CANCELLED",
      "REJECTED",
    ] as const;

    const defaultOpenHours = JSON.stringify({
      monday: { open: "09:00", close: "23:00" },
      tuesday: { open: "09:00", close: "23:00" },
      wednesday: { open: "09:00", close: "23:00" },
      thursday: { open: "09:00", close: "23:00" },
      friday: { open: "14:00", close: "23:30" },
      saturday: { open: "09:00", close: "23:30" },
      sunday: { open: "09:00", close: "23:00" },
    });

    let totalOrders = 0;
    let totalItems = 0;
    let totalEvents = 0;
    let totalProofs = 0;

    for (let h = 1; h <= HOTELS_COUNT; h++) {
      const hotelId = makeUuid("10000000", h);
      const ownerId = makeUuid("20000000", h);

      await pool.query(
        `INSERT INTO restaurants (id, name, slug, timezone, currency, default_language, open_hours, delivery_fee, minimum_order, is_active, updated_at)
         VALUES ($1, $2, $3, 'Asia/Karachi', 'PKR', 'en', $4::jsonb, 15000, 50000, true, NOW())`,
        [hotelId, `Load Hotel ${h}`, `load-hotel-${h}`, defaultOpenHours]
      );

      await pool.query(
        `INSERT INTO users (id, restaurant_id, name, email, password_hash, role, language, is_active, must_change_password, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'owner', 'en', true, false, NOW())`,
        [ownerId, hotelId, `Owner ${h}`, `owner${h}@load.local`, passwordHash]
      );

      await pool.query(
        `INSERT INTO notification_settings (id, restaurant_id, user_id, email_on_new_order, daily_summary, push_enabled, updated_at)
         VALUES ($1, $2, $3, true, false, true, NOW())`,
        [crypto.randomUUID(), hotelId, ownerId]
      );

      // 4 categories and 12 items per hotel
      const itemIds: string[] = [];
      for (let c = 1; c <= 4; c++) {
        const catId = makeUuid(`3000${String(h).padStart(4, "0")}`, c);
        await pool.query(
          `INSERT INTO menu_categories (id, restaurant_id, sort_order, updated_at) VALUES ($1, $2, $3, NOW())`,
          [catId, hotelId, c]
        );
        await pool.query(
          `INSERT INTO menu_translations (id, restaurant_id, entity_type, entity_id, language, name, aliases, updated_at)
           VALUES ($1, $2, 'category', $3, 'en', $4, $5, NOW())`,
          [crypto.randomUUID(), hotelId, catId, `Category ${c}`, [`cat${c}`]]
        );

        for (let m = 1; m <= 3; m++) {
          const itemIdx = (c - 1) * 3 + m;
          const itemId = makeUuid(`4000${String(h).padStart(4, "0")}`, itemIdx);
          itemIds.push(itemId);
          await pool.query(
            `INSERT INTO menu_items (id, restaurant_id, category_id, price, is_available, sort_order, updated_at)
             VALUES ($1, $2, $3, $4, true, $5, NOW())`,
            [itemId, hotelId, catId, 35000 + itemIdx * 5000, itemIdx]
          );
          await pool.query(
            `INSERT INTO menu_translations (id, restaurant_id, entity_type, entity_id, language, name, aliases, updated_at)
             VALUES ($1, $2, 'item', $3, 'en', $4, $5, NOW())`,
            [crypto.randomUUID(), hotelId, itemId, `Dish ${itemIdx}`, [`dish${itemIdx}`]]
          );
        }
      }

      // 300 customers per hotel
      const custIds: string[] = [];
      const custPhones: string[] = [];
      const custNames: string[] = [];
      for (let c = 1; c <= CUSTOMERS_PER_HOTEL; c++) {
        const cid = makeUuid(`5000${String(h).padStart(4, "0")}`, c);
        custIds.push(cid);
        custPhones.push(`+9230${String(h).padStart(2, "0")}${String(c).padStart(6, "0")}`);
        custNames.push(`Customer ${h}-${c}`);
      }

      await pool.query(
        `INSERT INTO customers (id, restaurant_id, phone, name, language, last_address, last_inbound_at, updated_at)
         SELECT x.id, $1::text, x.phone, x.name, 'en', 'Street 10, Lahore', NOW(), NOW()
         FROM UNNEST($2::text[], $3::text[], $4::text[]) AS x(id, phone, name)`,
        [hotelId, custIds, custPhones, custNames]
      );

      // Vary per-hotel order count slightly around 20,000 while keeping average exactly 20,000
      const delta = (h % 2 === 1 ? 1 : -1) * ((h % 5) * 500);
      const ordersForHotel = AVG_ORDERS_PER_HOTEL + delta;

      for (let offset = 0; offset < ordersForHotel; offset += BATCH_SIZE) {
        const count = Math.min(BATCH_SIZE, ordersForHotel - offset);

        const oIds: string[] = [];
        const oCustIds: string[] = [];
        const oNums: string[] = [];
        const oTypes: string[] = [];
        const oStatuses: string[] = [];
        const oPayMethods: string[] = [];
        const oPayStatuses: string[] = [];
        const oSubtotals: number[] = [];
        const oFees: number[] = [];
        const oTotals: number[] = [];
        const oCreated: Date[] = [];

        const oiIds: string[] = [];
        const oiOrderIds: string[] = [];
        const oiMenuIds: string[] = [];
        const oiNames: string[] = [];
        const oiPrices: number[] = [];
        const oiQtys: number[] = [];

        const evIds: string[] = [];
        const evOrderIds: string[] = [];
        const evStatuses: string[] = [];
        const evNotified: Array<boolean | null> = [];
        const evCreated: Date[] = [];

        const pfIds: string[] = [];
        const pfOrderIds: string[] = [];
        const pfKeys: string[] = [];
        const pfCreated: Date[] = [];

        for (let i = 0; i < count; i++) {
          const seq = offset + i + 1;
          const orderId = crypto.randomUUID();
          const custIdx = seq % CUSTOMERS_PER_HOTEL;
          const status = statuses[seq % statuses.length];
          const isOnline = seq % 3 === 0;
          const isDineIn = seq % 5 === 0;
          const payMethod = isOnline ? "online" : "cod";
          const payStatus = isOnline
            ? seq % 6 === 0
              ? "pending_check"
              : "verified"
            : "pending";
          const fee = isDineIn ? 0 : 15000;
          const item1Idx = seq % itemIds.length;
          const item2Idx = (seq + 3) % itemIds.length;
          const p1 = 35000 + (item1Idx + 1) * 5000;
          const p2 = 35000 + (item2Idx + 1) * 5000;
          const subtotal = p1 + p2;
          // Distribute across 12 months with heavier density in recent 30 days
          const ageMs =
            seq % 10 === 0
              ? ((seq * 7919) % (30 * 24 * 60 * 60 * 1000))
              : ((seq * 104729) % twelveMonthsMs);
          const createdAt = new Date(nowMs - ageMs);

          oIds.push(orderId);
          oCustIds.push(custIds[custIdx]);
          oNums.push(String(1000 + seq));
          oTypes.push(isDineIn ? "dine_in" : "delivery");
          oStatuses.push(status);
          oPayMethods.push(payMethod);
          oPayStatuses.push(payStatus);
          oSubtotals.push(subtotal);
          oFees.push(fee);
          oTotals.push(subtotal + fee);
          oCreated.push(createdAt);

          oiIds.push(crypto.randomUUID(), crypto.randomUUID());
          oiOrderIds.push(orderId, orderId);
          oiMenuIds.push(itemIds[item1Idx], itemIds[item2Idx]);
          oiNames.push(`Dish ${item1Idx + 1}`, `Dish ${item2Idx + 1}`);
          oiPrices.push(p1, p2);
          oiQtys.push(1, 1);

          evIds.push(crypto.randomUUID());
          evOrderIds.push(orderId);
          evStatuses.push("PENDING");
          evNotified.push(status === "PENDING" ? null : true);
          evCreated.push(createdAt);

          if (status !== "PENDING") {
            evIds.push(crypto.randomUUID());
            evOrderIds.push(orderId);
            evStatuses.push(status);
            evNotified.push(seq % 25 === 0 ? null : true);
            evCreated.push(new Date(createdAt.getTime() + 180_000));
          }

          if (isOnline) {
            pfIds.push(crypto.randomUUID());
            pfOrderIds.push(orderId);
            pfKeys.push(`load/${hotelId}/${orderId}.jpg`);
            pfCreated.push(createdAt);
          }
        }

        await pool.query(
          `INSERT INTO orders (id, restaurant_id, customer_id, number, type, status, payment_method, payment_status, subtotal, delivery_fee, total, created_at, updated_at)
           SELECT x.id, $1::text, x.cust_id, x.num, x.otype::"OrderType", x.ostatus::"OrderStatus", x.pmethod::"PaymentMethod", x.pstatus::"PaymentStatus", x.sub, x.fee, x.tot, x.created, x.created
           FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::int[], $10::int[], $11::int[], $12::timestamptz[])
             AS x(id, cust_id, num, otype, ostatus, pmethod, pstatus, sub, fee, tot, created)`,
          [
            hotelId,
            oIds,
            oCustIds,
            oNums,
            oTypes,
            oStatuses,
            oPayMethods,
            oPayStatuses,
            oSubtotals,
            oFees,
            oTotals,
            oCreated,
          ]
        );

        await pool.query(
          `INSERT INTO order_items (id, restaurant_id, order_id, menu_item_id, name_snapshot, price_snapshot, qty, created_at, updated_at)
           SELECT x.id, $1::text, x.oid, x.mid, x.name, x.price, x.qty, NOW(), NOW()
           FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::int[])
             AS x(id, oid, mid, name, price, qty)`,
          [hotelId, oiIds, oiOrderIds, oiMenuIds, oiNames, oiPrices, oiQtys]
        );

        await pool.query(
          `INSERT INTO order_events (id, restaurant_id, order_id, status, customer_notified, created_at)
           SELECT x.id, $1::text, x.oid, x.status::"OrderStatus", x.notified, x.created
           FROM UNNEST($2::text[], $3::text[], $4::text[], $5::boolean[], $6::timestamptz[])
             AS x(id, oid, status, notified, created)`,
          [hotelId, evIds, evOrderIds, evStatuses, evNotified, evCreated]
        );

        if (pfIds.length > 0) {
          await pool.query(
            `INSERT INTO payment_proofs (id, restaurant_id, order_id, storage_key, created_at)
             SELECT x.id, $1::text, x.oid, x.skey, x.created
             FROM UNNEST($2::text[], $3::text[], $4::text[], $5::timestamptz[])
               AS x(id, oid, skey, created)`,
            [hotelId, pfIds, pfOrderIds, pfKeys, pfCreated]
          );
        }

        totalOrders += oIds.length;
        totalItems += oiIds.length;
        totalEvents += evIds.length;
        totalProofs += pfIds.length;
      }

      if (h % 10 === 0 || h === HOTELS_COUNT) {
        console.log(
          `  Seeded ${h}/${HOTELS_COUNT} hotels (${totalOrders.toLocaleString()} orders)...`
        );
      }
    }

    console.log("Running ANALYZE on load-test database...");
    await pool.query("ANALYZE;");

    const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
    console.log(
      `Done in ${elapsedSec}s: ${HOTELS_COUNT} hotels, ${HOTELS_COUNT * CUSTOMERS_PER_HOTEL} customers, ${totalOrders} orders, ${totalItems} order_items, ${totalEvents} order_events, ${totalProofs} payment_proofs.`
    );
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] && process.argv[1].toLowerCase().includes("seedload");
if (isEntrypoint) {
  main().catch((err) => {
    console.error("db:seed-load failed:", (err as Error).message);
    process.exit(1);
  });
}
