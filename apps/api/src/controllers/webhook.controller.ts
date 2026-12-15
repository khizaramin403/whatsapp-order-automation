import { Request, Response, NextFunction } from "express";
import { captureApiException } from "../config/sentry";
import {
  WhatsappWebhookService,
  whatsappWebhookService,
} from "../services/whatsappWebhook.service";
import { AppError } from "../utils/errors";

export class WebhookController {
  constructor(private readonly service: WhatsappWebhookService = whatsappWebhookService) {}

  verifyWhatsapp = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const mode = typeof req.query["hub.mode"] === "string" ? req.query["hub.mode"] : undefined;
      const verifyToken =
        typeof req.query["hub.verify_token"] === "string"
          ? req.query["hub.verify_token"]
          : undefined;
      const challenge =
        typeof req.query["hub.challenge"] === "string" ? req.query["hub.challenge"] : undefined;

      const verifiedChallenge = this.service.verifySubscription(mode, verifyToken, challenge);
      res.status(200).type("text/plain").send(verifiedChallenge);
    } catch (error) {
      const requestId = (req.id as string) || (req.headers["x-request-id"] as string) || "unknown";
      if (!(error instanceof AppError) || error.statusCode >= 500 || error.code === "BAD_REQUEST") {
        captureApiException(error, {
          requestId,
          source: "webhook",
        });
      }
      next(error);
    }
  };

  receiveWhatsapp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!Buffer.isBuffer(req.body)) {
        throw AppError.unauthenticated("Invalid webhook signature");
      }

      const signatureHeader = req.header("x-hub-signature-256");
      await this.service.handleWebhookEvent(req.body, signatureHeader);

      res.status(200).json({ status: "ok" });
    } catch (error) {
      const requestId = (req.id as string) || (req.headers["x-request-id"] as string) || "unknown";
      if (!(error instanceof AppError) || error.statusCode >= 500 || error.code === "BAD_REQUEST") {
        captureApiException(error, {
          requestId,
          source: "webhook",
        });
      }
      next(error);
    }
  };
}

export const webhookController = new WebhookController();
