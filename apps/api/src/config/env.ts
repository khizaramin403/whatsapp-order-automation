import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const DEV_WA_TOKEN_ENC_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function isValid32ByteKey(value: string): boolean {
  const trimmed = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex").length === 32;
  }
  if (trimmed.length >= 43) {
    const decoded = Buffer.from(trimmed, "base64");
    return decoded.length === 32;
  }
  return false;
}

const envSchema = z
  .object({
    PORT: z.coerce.number().default(4000),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    DATABASE_MIGRATE_URL: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(1).optional()
    ),
    REDIS_URL: z.string().min(1, "REDIS_URL is required"),
    CORS_ORIGIN: z.string().default("http://localhost:3000"),

    // JWT & Authentication
    JWT_SECRET: z.string().default("dev_jwt_secret_change_me_in_production_min32chars!"),
    JWT_EXPIRES_IN: z.string().default("15m"),
    REFRESH_TOKEN_DAYS: z.coerce.number().int().min(7).max(30).default(14),
    REFRESH_TOKEN_COOKIE_NAME: z.string().default("refreshToken"),
    COOKIE_DOMAIN: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(1).optional()
    ),

    // WhatsApp Cloud API
    WA_APP_SECRET: z.string().min(1).default("dev_wa_app_secret_change_me"),
    WA_VERIFY_TOKEN: z.string().min(1).default("dev_wa_verify_token_change_me"),
    WA_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/, "WA_API_VERSION must match Meta Graph API format (e.g. v27.0)")
      .default("v27.0"),
    WA_GRAPH_BASE_URL: z
      .string()
      .url("WA_GRAPH_BASE_URL must be a valid URL")
      .default("https://graph.facebook.com"),
    WA_TOKEN_ENC_KEY: z
      .string()
      .refine(
        isValid32ByteKey,
        "WA_TOKEN_ENC_KEY must be a 32-byte key (64 hex characters or 32-byte base64)"
      )
      .default(DEV_WA_TOKEN_ENC_KEY),
    WA_OUTBOUND_RATE_MAX: z.coerce.number().int().positive().default(20),
    WA_OUTBOUND_RATE_DURATION_MS: z.coerce.number().int().positive().default(1000),
    WA_PHONE_NUMBER_ID: z.string().optional(),
    WA_BUSINESS_ACCOUNT_ID: z.string().optional(),
    WA_ACCESS_TOKEN: z.string().optional(),

    // Bot Safeguards (Step 4.6)
    BOT_HUMAN_TAKEOVER_HOURS: z.coerce.number().positive().default(2),
    BOT_IDLE_RESET_HOURS: z.coerce.number().positive().default(2),
    BOT_SPAM_MAX_PER_MIN: z.coerce.number().int().positive().default(20),
    BOT_SPAM_BLOCK_MINUTES: z.coerce.number().positive().default(10),

    // Web Push (Step 5.3)
    VAPID_PUBLIC_KEY: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(20, "VAPID_PUBLIC_KEY is invalid").optional()
    ),
    VAPID_PRIVATE_KEY: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(20, "VAPID_PRIVATE_KEY is invalid").optional()
    ),
    VAPID_SUBJECT: z
      .string()
      .refine(
        (val) => val.startsWith("mailto:") || val.startsWith("https://"),
        "VAPID_SUBJECT must start with mailto: or https://"
      )
      .default("mailto:admin@example.com"),

    // Email / SMTP (Step 5.4)
    SMTP_HOST: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(1, "SMTP_HOST is invalid").optional()
    ),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_USER: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(1, "SMTP_USER is invalid").optional()
    ),
    SMTP_PASSWORD: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(1, "SMTP_PASSWORD is invalid").optional()
    ),
    MAIL_FROM: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().min(3, "MAIL_FROM is invalid").optional()
    ),
    APP_BASE_URL: z
      .string()
      .url("APP_BASE_URL must be a valid URL")
      .default("http://localhost:3000"),

    // Error tracking (Sentry free tier — disabled when DSN is empty)
    SENTRY_DSN: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().url("SENTRY_DSN must be a valid URL").optional()
    ),
    SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.05),

    // Post-deploy smoke test mode (disables outgoing WhatsApp Meta API calls)
    SMOKE_TEST: z.preprocess(
      (val) => val === true || val === "true" || val === "1",
      z.boolean().default(false)
    ),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (
        !data.JWT_SECRET ||
        data.JWT_SECRET.length < 32 ||
        data.JWT_SECRET.includes("dev_jwt_secret") ||
        data.JWT_SECRET.includes("change_me") ||
        data.JWT_SECRET.toLowerCase() === "secret"
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "In production, JWT_SECRET must be at least 32 characters long and cannot use a default development secret",
          path: ["JWT_SECRET"],
        });
      }

      if (
        !data.WA_APP_SECRET ||
        data.WA_APP_SECRET.includes("dev_wa_app_secret") ||
        data.WA_APP_SECRET.includes("change_me")
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "In production, WA_APP_SECRET must be configured and cannot use a development default",
          path: ["WA_APP_SECRET"],
        });
      }

      if (
        !data.WA_VERIFY_TOKEN ||
        data.WA_VERIFY_TOKEN.includes("dev_wa_verify_token") ||
        data.WA_VERIFY_TOKEN.includes("change_me")
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "In production, WA_VERIFY_TOKEN must be configured and cannot use a development default",
          path: ["WA_VERIFY_TOKEN"],
        });
      }

      if (!data.WA_TOKEN_ENC_KEY || data.WA_TOKEN_ENC_KEY === DEV_WA_TOKEN_ENC_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "In production, WA_TOKEN_ENC_KEY must be configured and cannot use the development default key",
          path: ["WA_TOKEN_ENC_KEY"],
        });
      }

      if (!data.VAPID_PUBLIC_KEY || !data.VAPID_PRIVATE_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "In production, VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are required",
          path: ["VAPID_PUBLIC_KEY"],
        });
      }

      if (!data.SMTP_HOST || !data.SMTP_USER || !data.SMTP_PASSWORD || !data.MAIL_FROM) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "In production, SMTP_HOST, SMTP_USER, SMTP_PASSWORD, and MAIL_FROM are required",
          path: ["SMTP_HOST"],
        });
      }

      const corsOrigins = data.CORS_ORIGIN.split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);
      if (corsOrigins.length === 0 || corsOrigins.includes("*")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "In production, CORS_ORIGIN must specify an explicit origin allow-list (cannot contain '*')",
          path: ["CORS_ORIGIN"],
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  process.stderr.write("❌ Invalid or missing environment configuration:\n");
  for (const [key, issues] of Object.entries(parsed.error.flatten().fieldErrors)) {
    process.stderr.write(` - ${key}: ${(issues as string[]).join(", ")}\n`);
  }
  process.exit(1);
}

export const env = parsed.data;
export type Env = z.infer<typeof envSchema>;
