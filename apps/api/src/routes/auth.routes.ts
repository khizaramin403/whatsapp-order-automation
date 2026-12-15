import { Router } from "express";
import { z } from "zod";
import { authController } from "../controllers/auth.controller";
import { authenticate, tenant } from "../middleware/auth";
import { validate } from "../middleware/validate";
import {
  loginIpLimiter,
  loginEmailLimiter,
  loginLimiter,
  refreshLimiter,
  dashboardLimiter,
} from "../middleware/rateLimiter";

export const loginSchema = z.object({
  email: z.string().email("A valid email address is required"),
  password: z.string().min(1, "Password is required"),
});

export const languageSchema = z.object({
  language: z.enum(["en", "ar", "ur-Latn"], {
    errorMap: () => ({ message: "Language must be one of: en, ar, ur-Latn" }),
  }),
});

export const changePasswordSchema = z.object({
  current_password: z.string().min(1, "Current password is required"),
  new_password: z
    .string()
    .min(8, "New password must be at least 8 characters")
    .max(128, "New password must be at most 128 characters"),
});

export const authRouter = Router();

authRouter.post(
  "/login",
  loginIpLimiter,
  loginEmailLimiter,
  loginLimiter,
  validate({ body: loginSchema }),
  authController.login
);
authRouter.post("/refresh", refreshLimiter, authController.refresh);
authRouter.post("/logout", refreshLimiter, authController.logout);
authRouter.get("/me", authenticate, tenant, dashboardLimiter, authController.me);
authRouter.patch(
  "/me",
  authenticate,
  tenant,
  dashboardLimiter,
  validate({ body: languageSchema }),
  authController.updateLanguage
);
authRouter.post(
  "/change-password",
  authenticate,
  tenant,
  dashboardLimiter,
  validate({ body: changePasswordSchema }),
  authController.changePassword
);

export default authRouter;
