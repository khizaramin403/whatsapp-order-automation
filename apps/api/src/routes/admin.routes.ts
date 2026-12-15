import { Router } from "express";
import { z } from "zod";
import { Role } from "@prisma/client";
import { adminController } from "../controllers/admin.controller";
import { authenticate, requireRole } from "../middleware/auth";
import { dashboardLimiter } from "../middleware/rateLimiter";
import { validate } from "../middleware/validate";

export const createRestaurantSchema = z.object({
  name: z.string().trim().min(2, "Hotel name must be at least 2 characters"),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must contain lowercase letters, numbers, and hyphens only")
    .min(2)
    .max(80)
    .optional(),
  currency: z
    .string()
    .trim()
    .length(3, "Currency must be a 3-letter ISO code (e.g. PKR, AED, SAR)")
    .transform((val) => val.toUpperCase())
    .default("PKR"),
  timezone: z.string().trim().min(1, "Timezone is required").default("Asia/Karachi"),
  default_language: z.enum(["en", "ar", "ur-Latn"]).default("en"),
  owner_name: z.string().trim().min(2, "Owner name must be at least 2 characters"),
  owner_email: z.string().trim().email("A valid owner email is required"),
});

export const listRestaurantsQuerySchema = z.object({
  search: z.string().trim().optional(),
  is_active: z.preprocess((val) => {
    if (val === "true" || val === true) return true;
    if (val === "false" || val === false) return false;
    return undefined;
  }, z.boolean().optional()),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
});

export const restaurantIdParamSchema = z.object({
  id: z.string().uuid("Invalid restaurant ID format"),
});

export const updateRestaurantStatusSchema = z.object({
  is_active: z.boolean(),
});

export const adminRouter = Router();

adminRouter.use(authenticate, dashboardLimiter, requireRole(Role.super_admin));

adminRouter.get(
  "/restaurants",
  validate({ query: listRestaurantsQuerySchema }),
  adminController.listRestaurants
);

adminRouter.post(
  "/restaurants",
  validate({ body: createRestaurantSchema }),
  adminController.createRestaurant
);

adminRouter.patch(
  "/restaurants/:id",
  validate({ params: restaurantIdParamSchema, body: updateRestaurantStatusSchema }),
  adminController.updateRestaurantStatus
);

adminRouter.post("/sentry-test", adminController.triggerSentryTestError);

export default adminRouter;
