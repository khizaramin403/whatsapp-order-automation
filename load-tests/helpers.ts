import crypto from "crypto";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import dotenv from "dotenv";
import pg from "pg";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { Role } from "@prisma/client";
import { encryptWhatsappToken } from "../apps/api/src/whatsapp/tokenCrypto";
import { signWhatsappPayload } from "../apps/api/src/whatsapp/signature";

const execFileAsync = promisify(execFile);

dotenv.config({ path: path.resolve(__dirname, "../apps/api/.env") });

export const LOAD_DB_NAME = "whatsapp_orders_load";
export const LOAD_APP_DATABASE_URL =
  "postgresql://whatsapp_app:whatsapp_app_dev@localhost:5432/whatsapp_orders_load?schema=public&connection_limit=10";
export const LOAD_WORKER_DATABASE_URL =
  "postgresql://whatsapp_app:whatsapp_app_dev@localhost:5432/whatsapp_orders_load?schema=public&connection_limit=5";
export const LOAD_MIGRATE_DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/whatsapp_orders_load?schema=public";

export function assertSafeLoadDatabaseUrl(rawUrl: string | undefined): string {
  if (!rawUrl || rawUrl.trim() === "") {
    throw new Error("DATABASE_URL must be set and point to whatsapp_orders_load.");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run load test with NODE_ENV=production.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid DATABASE_URL format.");
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1") {
    throw new Error(`Refusing non-local load database host: ${host}`);
  }

  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== LOAD_DB_NAME) {
    throw new Error(`Refusing to run load test against '${dbName}'; must be '${LOAD_DB_NAME}'.`);
  }

  return rawUrl;
}

export interface LoadUserCredential {
  userId: string;
  restaurantId: string;
  email: string;
  role: Role;
  token: string;
}

export interface LoadHotelWhatsapp {
  restaurantId: string;
  phoneNumberId: string;
}

export interface PreparedLoadData {
  users: LoadUserCredential[];
  hotels: LoadHotelWhatsapp[];
}

function makeUuid(prefixHex: string, index: number): string {
  return `${prefixHex.slice(0, 8)}-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

export async function prepareLoadFixtures(
  adminUrl: string = process.env.DATABASE_MIGRATE_URL || LOAD_MIGRATE_DATABASE_URL
): Promise<PreparedLoadData> {
  assertSafeLoadDatabaseUrl(adminUrl);

  const jwtSecret =
    process.env.JWT_SECRET || "dev_jwt_secret_change_me_in_production_min32chars!";
  const encKey =
    process.env.WA_TOKEN_ENC_KEY ||
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  try {
    const hotelCheck = await pool.query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM restaurants"
    );
    if ((hotelCheck.rows[0]?.cnt ?? 0) < 50) {
      throw new Error(
        `Load database has only ${hotelCheck.rows[0]?.cnt ?? 0} hotels. Run db:seed-load first.`
      );
    }

    const passwordHash = await bcrypt.hash("LoadTest123!", 10);

    // Ensure 50 primary owners + 50 secondary owners = 100 distinct users across 50 hotels
    for (let h = 1; h <= 50; h++) {
      const hotelId = makeUuid("10000000", h);
      const coOwnerId = makeUuid("21000000", h);
      await pool.query(
        `INSERT INTO users (id, restaurant_id, name, email, password_hash, role, language, is_active, must_change_password, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'owner', 'en', true, false, NOW())
         ON CONFLICT (email) DO UPDATE SET role = 'owner', is_active = true`,
        [coOwnerId, hotelId, `Co-Owner ${h}`, `coowner${h}@load.local`, passwordHash]
      );
    }

    // Ensure WhatsApp channel configs for Hotels 1..10 (used by signed webhook load tests)
    const encryptedFakeToken = encryptWhatsappToken("fake_load_test_access_token", encKey);
    const hotels: LoadHotelWhatsapp[] = [];
    for (let h = 1; h <= 10; h++) {
      const hotelId = makeUuid("10000000", h);
      const phoneNumberId = `load_wa_${h}`;
      const wabaId = `load_waba_${h}`;
      await pool.query(
        `INSERT INTO restaurant_whatsapp (id, restaurant_id, phone_number_id, waba_id, access_token_enc, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (restaurant_id) DO UPDATE SET
           phone_number_id = EXCLUDED.phone_number_id,
           access_token_enc = EXCLUDED.access_token_enc,
           updated_at = NOW()`,
        [makeUuid("60000000", h), hotelId, phoneNumberId, wabaId, encryptedFakeToken]
      );
      hotels.push({ restaurantId: hotelId, phoneNumberId });
    }

    const userRows = await pool.query<{
      id: string;
      restaurant_id: string;
      email: string;
      role: Role;
    }>(
      `SELECT id, restaurant_id, email, role
       FROM users
       WHERE is_active = true
         AND restaurant_id IS NOT NULL
         AND role = 'owner'
         AND (email LIKE 'owner%@load.local' OR email LIKE 'coowner%@load.local')
       ORDER BY email ASC
       LIMIT 100`
    );

    const users: LoadUserCredential[] = userRows.rows.map((u) => ({
      userId: u.id,
      restaurantId: u.restaurant_id,
      email: u.email,
      role: u.role,
      token: jwt.sign(
        { userId: u.id, restaurantId: u.restaurant_id, role: u.role },
        jwtSecret,
        { expiresIn: "30m" }
      ),
    }));

    return { users, hotels };
  } finally {
    await pool.end();
  }
}

export async function cleanupLoadArtifacts(
  adminUrl: string = process.env.DATABASE_MIGRATE_URL || LOAD_MIGRATE_DATABASE_URL
): Promise<void> {
  assertSafeLoadDatabaseUrl(adminUrl);
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  try {
    await pool.query(
      `DELETE FROM messages WHERE wa_message_id LIKE 'wamid.load.%' OR wa_message_id LIKE 'wamid.fake.load.%'`
    );
    await pool.query(
      `DELETE FROM conversations WHERE customer_id IN (SELECT id FROM customers WHERE phone LIKE '+92309%')`
    );
    await pool.query(`DELETE FROM customers WHERE phone LIKE '+92309%'`);
  } finally {
    await pool.end();
  }
}

export function buildSignedWhatsappWebhookRequest(options: {
  phoneNumberId: string;
  fromPhone: string;
  waMessageId: string;
  text: string;
  customerName?: string;
  appSecret: string;
}): { rawBody: string; signature: string } {
  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_load_test",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: options.phoneNumberId,
                phone_number_id: options.phoneNumberId,
              },
              contacts: [
                {
                  profile: { name: options.customerName || "Load Customer" },
                  wa_id: options.fromPhone,
                },
              ],
              messages: [
                {
                  from: options.fromPhone,
                  id: options.waMessageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body: options.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(payload);
  const signature = signWhatsappPayload(rawBody, options.appSecret);
  return { rawBody, signature };
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export interface ProcessSample {
  rssMb: number;
  cpuSeconds: number;
}

export async function sampleWindowsProcess(pid: number): Promise<ProcessSample | null> {
  if (process.platform !== "win32") return null;
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { Write-Output "$($p.WorkingSet64),$($p.TotalProcessorTime.TotalSeconds)" }`,
      ],
      { timeout: 4000 }
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const [wsStr, cpuStr] = trimmed.split(",");
    const wsBytes = Number(wsStr);
    const cpuSec = Number(cpuStr);
    if (!Number.isFinite(wsBytes) || !Number.isFinite(cpuSec)) return null;
    return {
      rssMb: Number((wsBytes / (1024 * 1024)).toFixed(1)),
      cpuSeconds: Number(cpuSec.toFixed(2)),
    };
  } catch {
    return null;
  }
}

export function createRunTag(): string {
  return `load.${Date.now()}.${crypto.randomBytes(3).toString("hex")}`;
}
