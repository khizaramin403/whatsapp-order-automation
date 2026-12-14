import { Router } from "express";
import { z } from "zod";
import { pushController } from "../controllers/push.controller";
import { authenticate, tenant } from "../middleware/auth";
import { validate } from "../middleware/validate";
import { dashboardLimiter } from "../middleware/rateLimiter";

export const subscribePushSchema = z.object({
  endpoint: z.string().url("Valid push subscription endpoint URL is required"),
  keys: z.object({
    p256dh: z.string().min(1, "p256dh key is required"),
    auth: z.string().min(1, "auth key is required"),
  }),
  push_enabled: z.boolean().optional(),
});

export const pushRouter = Router();

pushRouter.use(authenticate, tenant, dashboardLimiter);

pushRouter.post(
  "/subscribe",
  validate({ body: subscribePushSchema }),
  pushController.subscribe
);

export default pushRouter;
