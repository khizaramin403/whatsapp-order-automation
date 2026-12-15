import { Request, Response, NextFunction } from "express";
import { captureApiException, isSentryEnabled } from "../config/sentry";
import { adminService, AdminService } from "../services/admin.service";
import { AppError } from "../utils/errors";
import { sendSuccess } from "../utils/response";

export class AdminController {
  constructor(private readonly service: AdminService = adminService) {}

  createRestaurant = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw AppError.unauthenticated("Authentication required");
      }

      const result = await this.service.createRestaurant(req.body, req.user);
      sendSuccess(res, result, undefined, 201);
    } catch (error) {
      next(error);
    }
  };

  listRestaurants = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw AppError.unauthenticated("Authentication required");
      }

      const { search, is_active, page, pageSize } = req.query as {
        search?: string;
        is_active?: boolean;
        page?: number;
        pageSize?: number;
      };

      const { restaurants, meta } = await this.service.listRestaurants(req.user, {
        search,
        is_active,
        page,
        pageSize,
      });

      sendSuccess(res, restaurants, meta);
    } catch (error) {
      next(error);
    }
  };

  updateRestaurantStatus = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw AppError.unauthenticated("Authentication required");
      }

      const updated = await this.service.setRestaurantActiveStatus(
        req.user,
        req.params.id,
        req.body.is_active
      );

      sendSuccess(res, updated);
    } catch (error) {
      next(error);
    }
  };

  triggerSentryTestError = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw AppError.unauthenticated("Authentication required");
      }

      const requestId = (req.id as string) || (req.headers["x-request-id"] as string) || "unknown";
      const syntheticError = new Error(
        "Sentry verification test error (scrub check phone +923001234567)"
      );
      const eventId = captureApiException(syntheticError, {
        restaurantId: req.user.restaurantId ?? "system",
        userId: req.user.userId,
        role: req.user.role,
        requestId,
        source: "admin:sentry-test",
        extra: {
          phone: "+923001234567",
          address: "House 12, F-7, Islamabad",
        },
      });

      sendSuccess(res, {
        sentryEnabled: isSentryEnabled(),
        eventId,
      });
    } catch (error) {
      next(error);
    }
  };
}

export const adminController = new AdminController();
