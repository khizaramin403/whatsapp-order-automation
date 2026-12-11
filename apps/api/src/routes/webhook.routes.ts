import { Router } from "express";
import { webhookController } from "../controllers/webhook.controller";
import { webhookLimiter } from "../middleware/rateLimiter";

export const webhookRouter = Router();

webhookRouter.get("/whatsapp", webhookLimiter, webhookController.verifyWhatsapp);
webhookRouter.post("/whatsapp", webhookLimiter, webhookController.receiveWhatsapp);

export default webhookRouter;
