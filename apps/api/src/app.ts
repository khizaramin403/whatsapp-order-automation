import express, { Express, Request, Response, NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import crypto from "crypto";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import { env, getLogContext, pingDatabase, pingRedis, runWithLogContext } from "./config";
import { logger } from "./utils/logger";
import { errorHandler } from "./middleware";
import { apiV1Router } from "./routes";
import { AppError } from "./utils/errors";
import swaggerUi from "swagger-ui-express";
import { openapiDocument } from "./docs/openapi";

export interface ReadinessDeps {
  pingDb?: (timeoutMs?: number) => Promise<boolean>;
  pingRedis?: (timeoutMs?: number) => Promise<boolean>;
  timeoutMs?: number;
}

export interface ReadinessResult {
  ready: boolean;
  checks: {
    postgres: "ok" | "down";
    redis: "ok" | "down";
  };
  timestamp: string;
}

export async function checkReadiness(deps: ReadinessDeps = {}): Promise<ReadinessResult> {
  const timeoutMs = deps.timeoutMs ?? 1500;
  const dbCheck = deps.pingDb ?? pingDatabase;
  const redisCheck = deps.pingRedis ?? pingRedis;

  const [pgOk, redisOk] = await Promise.all([dbCheck(timeoutMs), redisCheck(timeoutMs)]);
  return {
    ready: pgOk && redisOk,
    checks: {
      postgres: pgOk ? "ok" : "down",
      redis: redisOk ? "ok" : "down",
    },
    timestamp: new Date().toISOString(),
  };
}

export function createApp(readinessDeps: ReadinessDeps = {}): Express {
  const app = express();

  // Trust reverse proxy for rate limiting and IP resolution
  app.set("trust proxy", 1);

  // Security headers & CORS allow-list from environment
  const allowedOrigins = env.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow server-to-server / same-origin / curl requests without an Origin header
        if (!origin) {
          callback(null, true);
          return;
        }
        if (allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
      exposedHeaders: ["X-Request-Id"],
    })
  );

  // Raw body parser ONLY for WhatsApp webhook POST before JSON parser
  app.post(
    "/api/v1/webhooks/whatsapp",
    express.raw({
      type: ["application/json", "text/plain", "*/*"],
      limit: "2mb",
    })
  );

  // Body and cookie parsers (bounded JSON size for dashboard routes)
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Set X-Request-Id response header & bind request context before request logger
  app.use((req, res, next) => {
    const incoming = req.headers["x-request-id"];
    const requestId =
      typeof incoming === "string" && incoming.trim().length > 0 && incoming.length <= 128
        ? incoming.trim()
        : crypto.randomUUID();
    res.setHeader("X-Request-Id", requestId);
    runWithLogContext({ requestId }, () => {
      next();
    });
  });

  // Request logging with correlation ID (health/ready excluded from info access logs)
  app.use(
    pinoHttp({
      logger,
      genReqId: () => getLogContext().requestId || crypto.randomUUID(),
      autoLogging: {
        ignore: (req) => {
          const pathname = (req.url || "").split("?")[0];
          return pathname === "/health" || pathname === "/ready";
        },
      },
      customProps: (req) => {
        const expressReq = req as unknown as Request;
        const activeCtx = getLogContext();
        const props: Record<string, unknown> = {};
        if (!activeCtx.requestId && req.id) {
          props.requestId = String(req.id);
        }
        if (!activeCtx.restaurantId && expressReq.user?.restaurantId) {
          props.restaurantId = expressReq.user.restaurantId;
        }
        if (!activeCtx.userId && expressReq.user?.userId) {
          props.userId = expressReq.user.userId;
        }
        return props;
      },
      customLogLevel: (_req, res, err) => {
        if (res.statusCode >= 500 || err) return "error";
        if (res.statusCode >= 400) return "warn";
        return "info";
      },
    })
  );

  // Liveness & readiness probes (outside /api/v1, no auth, no rate limits, no info logs)
  app.get("/health", (_req: Request, res: Response) => {
    res.status(200).json({ status: "ok" });
  });

  app.get("/ready", async (_req: Request, res: Response) => {
    const result = await checkReadiness(readinessDeps);
    res.status(result.ready ? 200 : 503).json({
      status: result.ready ? "ready" : "not_ready",
      checks: result.checks,
      timestamp: result.timestamp,
    });
  });

  // Mount all API endpoints under /api/v1
  app.use("/api/v1", apiV1Router);

  // OpenAPI interactive documentation (non-production only)
  if (env.NODE_ENV !== "production") {
    app.get("/api/docs/openapi.json", (_req: Request, res: Response) => {
      res.status(200).json(openapiDocument);
    });
    app.use(
      "/api/docs",
      (_req: Request, res: Response, next: NextFunction) => {
        res.removeHeader("Content-Security-Policy");
        next();
      },
      swaggerUi.serve,
      swaggerUi.setup(openapiDocument)
    );
  }

  // 404 for unknown routes
  app.use((_req: Request, _res: Response, next: NextFunction) => {
    next(new AppError("Route not found", 404, "NOT_FOUND"));
  });

  // Centralized error handler
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;
