import { Router } from "express";
import { z } from "zod";
import { webhookController } from "../controllers/webhook.controller";
import { webhookLimiter } from "../middleware/rateLimiter";
import { validate } from "../middleware/validate";

export const webhookVerifyQuerySchema = z.object({
  "hub.mode": z.string().optional(),
  "hub.verify_token": z.string().optional(),
  "hub.challenge": z.string().optional(),
});

export const webhookRouter = Router();

webhookRouter.get(
  "/whatsapp",
  webhookLimiter,
  validate({ query: webhookVerifyQuerySchema }),
  webhookController.verifyWhatsapp
);
webhookRouter.post("/whatsapp", webhookLimiter, webhookController.receiveWhatsapp);

export default webhookRouter;
