import { Request, Response, NextFunction } from "express";
import { pushService, PushService } from "../services/push.service";
import { sendSuccess } from "../utils/response";
import { AppError } from "../utils/errors";

export class PushController {
  constructor(private readonly service: PushService = pushService) {}

  subscribe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw AppError.unauthenticated("Authentication required");
      }

      const result = await this.service.subscribe(req.user, req.body);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  };
}

export const pushController = new PushController();
