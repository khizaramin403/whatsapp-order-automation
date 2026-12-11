import pino from "pino";
import { env } from "../config";

export const logger = pino({
  level: env.NODE_ENV === "production" ? "info" : "debug",
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "res.headers['set-cookie']",
      "req.body.password",
      "req.body.passwordPlain",
      "req.body.phone",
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
      "*.authorization",
      "*.phone",
      "req.query['hub.verify_token']",
    ],
    censor: "[REDACTED]",
  },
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

