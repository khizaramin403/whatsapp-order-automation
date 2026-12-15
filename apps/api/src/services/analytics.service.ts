import { Role } from "@prisma/client";
import {
  analyticsRepository,
  AnalyticsRepository,
  AnalyticsSummaryResult,
} from "../repositories/analytics.repository";
import { AppError } from "../utils/errors";
import { AccessTokenPayload } from "./auth.service";

export const MAX_ANALYTICS_RANGE_DAYS = 90;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class AnalyticsService {
  constructor(private readonly analyticsRepo: AnalyticsRepository = analyticsRepository) {}

  private getEffectiveRestaurantId(user: AccessTokenPayload): string {
    if (!user.restaurantId) {
      throw AppError.forbidden("No restaurant associated with this user account");
    }
    return user.restaurantId;
  }

  private assertOwner(user: AccessTokenPayload): void {
    if (user.role !== Role.owner) {
      throw AppError.forbidden("Only the hotel owner can view analytics");
    }
  }

  async getSummary(
    user: AccessTokenPayload,
    range: "today" | "7d" | "30d" = "today",
    customFrom?: Date,
    customTo?: Date
  ): Promise<AnalyticsSummaryResult> {
    this.assertOwner(user);
    const restaurantId = this.getEffectiveRestaurantId(user);

    const now = new Date();
    const dateTo: Date = customTo || now;
    let dateFrom: Date;

    if (customFrom) {
      dateFrom = customFrom;
    } else if (range === "7d") {
      dateFrom = new Date(dateTo.getTime() - 7 * MS_PER_DAY);
    } else if (range === "30d") {
      dateFrom = new Date(dateTo.getTime() - 30 * MS_PER_DAY);
    } else {
      dateFrom = new Date(dateTo.getFullYear(), dateTo.getMonth(), dateTo.getDate(), 0, 0, 0, 0);
    }

    if (dateFrom.getTime() > dateTo.getTime()) {
      throw AppError.validation("dateFrom must be before or equal to dateTo");
    }

    const spanDays = (dateTo.getTime() - dateFrom.getTime()) / MS_PER_DAY;
    if (spanDays > MAX_ANALYTICS_RANGE_DAYS) {
      throw AppError.validation(
        `Analytics date range cannot exceed ${MAX_ANALYTICS_RANGE_DAYS} days`
      );
    }

    return this.analyticsRepo.getSummary(restaurantId, range, dateFrom, dateTo);
  }
}

export const analyticsService = new AnalyticsService();
