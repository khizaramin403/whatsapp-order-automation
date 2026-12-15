import pino from "pino";
import { env } from "../config/env";
import { getLogContext } from "../config/requestContext";
import { getTenantContext } from "../config/tenantContext";
import { maskSensitiveText, scrubSensitiveValue } from "./mask";

export const PINO_REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-hub-signature-256']",
  "res.headers['set-cookie']",
  "req.body.password",
  "req.body.passwordPlain",
  "req.body.current_password",
  "req.body.new_password",
  "req.body.phone",
  "phone",
  "recipient",
  "token",
  "accessToken",
  "refreshToken",
  "secret",
  "password",
  "passwordPlain",
  "temporaryPassword",
  "tempPassword",
  "current_password",
  "new_password",
  "authorization",
  "SENTRY_DSN",
  "DATABASE_URL",
  "DATABASE_MIGRATE_URL",
  "REDIS_URL",
  "WA_ACCESS_TOKEN",
  "WA_APP_SECRET",
  "WA_TOKEN_ENC_KEY",
  "WA_VERIFY_TOKEN",
  "JWT_SECRET",
  "VAPID_PRIVATE_KEY",
  "*.VAPID_PRIVATE_KEY",
  "SMTP_PASSWORD",
  "*.SMTP_PASSWORD",
  "*.smtp_password",
  "smtpPass",
  "mailPass",
  "*.p256dh",
  "*.auth",
  "keys.p256dh",
  "keys.auth",
  "*.password",
  "*.password_hash",
  "*.passwordPlain",
  "*.accessToken",
  "*.refreshToken",
  "*.token",
  "*.token_hash",
  "*.access_token_enc",
  "*.wa_access_token",
  "*.WA_ACCESS_TOKEN",
  "*.wa_token_enc_key",
  "*.WA_TOKEN_ENC_KEY",
  "*.wa_app_secret",
  "*.wa_verify_token",
  "*.verify_token",
  "*.app_secret",
  "*.secret",
  "*.authorization",
  "*.*.token",
  "*.*.accessToken",
  "req.query['hub.verify_token']",
];

export const pinoHooks: pino.LoggerOptions["hooks"] = {
  logMethod(inputArgs, method) {
    const maskedArgs = inputArgs.map((arg) =>
      typeof arg === "string" ? maskSensitiveText(arg) : arg
    ) as Parameters<typeof method>;
    return method.apply(this, maskedArgs);
  },
};

export const pinoFormatters: pino.LoggerOptions["formatters"] = {
  log(object) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(object)) {
      if (key === "req" || key === "res" || key === "err") {
        out[key] = val;
      } else {
        out[key] = scrubSensitiveValue(val);
      }
    }
    return out;
  },
};

export function pinoMixin(): Record<string, string> {
  const reqCtx = getLogContext();
  const tenantCtx = getTenantContext();
  const restaurantId = reqCtx.restaurantId ?? tenantCtx?.restaurantId;
  const out: Record<string, string> = {};
  if (reqCtx.requestId) out.requestId = reqCtx.requestId;
  if (restaurantId) out.restaurantId = restaurantId;
  if (reqCtx.userId) out.userId = reqCtx.userId;
  return out;
}

export const logger = pino({
  level: env.NODE_ENV === "production" ? "info" : "debug",
  redact: {
    paths: PINO_REDACT_PATHS,
    censor: "[REDACTED]",
  },
  mixin: pinoMixin,
  formatters: pinoFormatters,
  hooks: pinoHooks,
  transport:
    env.NODE_ENV === "development"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss Z",
            ignore: "pid,hostname",
          },
        }
      : undefined,
});
