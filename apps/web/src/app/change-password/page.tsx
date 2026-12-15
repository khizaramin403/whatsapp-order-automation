"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { CircleAlert, Eye, EyeOff, LogOut } from "lucide-react";

import { useAuth } from "@/stores/auth.store";
import {
  ApiError,
  changePassword,
  getApiErrorMessage,
  logout,
  restoreSession,
} from "@/lib/api";
import { setLocale } from "@/actions/locale";
import { ROLE_HOME_PAGES } from "@/components/layout/RoleGuard";
import { BRAND_NAME } from "@/config/brand";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Spinner } from "@/components/ui/spinner";

const emptySubscribe = () => () => {};

export default function ChangePasswordPage() {
  const t = useTranslations("changePassword");
  const tErrors = useTranslations("errors");
  const currentLocale = useLocale();
  const router = useRouter();

  const accessToken = useAuth((s) => s.accessToken);
  const user = useAuth((s) => s.user);
  const isInitialized = useAuth((s) => s.isInitialized);
  const setMustChangePassword = useAuth((s) => s.setMustChangePassword);
  const clearAuth = useAuth((s) => s.clearAuth);

  const isClient = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const [showCurrent, setShowCurrent] = React.useState(false);
  const [showNew, setShowNew] = React.useState(false);
  const [showConfirm, setShowConfirm] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!isClient) return;

    if (isInitialized) {
      if (!accessToken || !user) {
        router.replace("/login");
        return;
      }
      if (!user.must_change_password) {
        router.replace(ROLE_HOME_PAGES[user.role] || "/orders");
      }
      return;
    }

    let cancelled = false;
    const init = async () => {
      const profile = await restoreSession();
      if (cancelled) return;
      if (!profile) {
        router.replace("/login");
        return;
      }
      if (profile.language && profile.language !== currentLocale) {
        await setLocale(profile.language);
        router.refresh();
      }
      if (!profile.must_change_password) {
        router.replace(ROLE_HOME_PAGES[profile.role] || "/orders");
      }
    };

    void init();
    return () => {
      cancelled = true;
    };
  }, [isClient, isInitialized, accessToken, user, currentLocale, router]);

  const schema = React.useMemo(
    () =>
      z
        .object({
          current_password: z.string().min(1, { message: t("errors.currentRequired") }),
          new_password: z.string().min(8, { message: t("errors.newMinLength") }),
          confirm_password: z.string().min(1, { message: t("errors.mismatch") }),
        })
        .refine((vals) => vals.new_password === vals.confirm_password, {
          message: t("errors.mismatch"),
          path: ["confirm_password"],
        })
        .refine((vals) => vals.new_password !== vals.current_password, {
          message: t("errors.sameAsCurrent"),
          path: ["new_password"],
        }),
    [t]
  );

  type FormValues = z.infer<typeof schema>;

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      current_password: "",
      new_password: "",
      confirm_password: "",
    },
  });

  const onSubmit = async (values: FormValues) => {
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      await changePassword({
        current_password: values.current_password,
        new_password: values.new_password,
      });

      setMustChangePassword(false);
      toast.success(t("successToast"));

      const targetHome = user ? ROLE_HOME_PAGES[user.role] || "/orders" : "/orders";
      router.replace(targetHome);
      router.refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "BAD_REQUEST") {
        setErrorMessage(t("errors.incorrectCurrent"));
      } else {
        setErrorMessage(getApiErrorMessage(err, tErrors));
      }
      setIsSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await logout();
    } catch {
      // Ignore network errors on logout and clear local session
    } finally {
      clearAuth();
      router.replace("/login");
    }
  };

  if (!isClient || !isInitialized || !accessToken || !user) {
    return (
      <div className="min-h-screen bg-[#F7F7F7] flex items-center justify-center p-4">
        <Card className="w-full max-w-[440px] p-6 space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F7F7] text-[#10202D] flex flex-col items-center justify-center p-4 sm:p-6 relative">
      <div className="absolute top-6 end-6">
        <LanguageSwitcher />
      </div>

      <Card className="w-full max-w-[440px] p-6 sm:p-8 bg-white border border-[#E2E5E9] rounded-[12px]">
        <div className="flex items-center justify-between gap-3 mb-6">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-[8px] bg-[#10202D] border border-[#22394B] flex items-center justify-center text-[#C7A667] font-brand font-semibold text-xl shrink-0">
              {BRAND_NAME.charAt(0)}
            </div>
            <span className="font-brand font-semibold text-lg text-[#10202D]">
              {BRAND_NAME}
            </span>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleSignOut}
            disabled={isSubmitting}
            className="text-[#5F6C79] hover:text-[#10202D]"
          >
            <LogOut className="h-4 w-4 me-1.5" />
            <span>{t("signOutButton")}</span>
          </Button>
        </div>

        <h1 className="text-[24px] leading-8 font-semibold text-[#10202D] text-start">
          {t("title")}
        </h1>
        <p className="text-sm text-[#5F6C79] mt-1 mb-6 text-start">
          {t("subtitle")}
        </p>

        {errorMessage && (
          <Alert variant="destructive" className="mb-5">
            <CircleAlert className="h-4 w-4" />
            <div>
              <AlertTitle>{errorMessage}</AlertTitle>
            </div>
          </Alert>
        )}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="current_password" className="text-[13px] font-medium text-[#10202D]">
              {t("currentLabel")}
            </Label>
            <div className="relative">
              <Input
                id="current_password"
                type={showCurrent ? "text" : "password"}
                autoComplete="current-password"
                placeholder={t("currentPlaceholder")}
                disabled={isSubmitting}
                aria-invalid={!!errors.current_password}
                className={errors.current_password ? "pe-10 border-[#B3392F]" : "pe-10"}
                {...register("current_password")}
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                disabled={isSubmitting}
                className="absolute end-3 top-1/2 -translate-y-1/2 text-[#5F6C79] hover:text-[#10202D]"
                aria-label={showCurrent ? t("hidePassword") : t("showPassword")}
              >
                {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {errors.current_password && (
              <p className="text-xs text-[#8E2A22]" role="alert">
                {errors.current_password.message}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new_password" className="text-[13px] font-medium text-[#10202D]">
              {t("newLabel")}
            </Label>
            <div className="relative">
              <Input
                id="new_password"
                type={showNew ? "text" : "password"}
                autoComplete="new-password"
                placeholder={t("newPlaceholder")}
                disabled={isSubmitting}
                aria-invalid={!!errors.new_password}
                className={errors.new_password ? "pe-10 border-[#B3392F]" : "pe-10"}
                {...register("new_password")}
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                disabled={isSubmitting}
                className="absolute end-3 top-1/2 -translate-y-1/2 text-[#5F6C79] hover:text-[#10202D]"
                aria-label={showNew ? t("hidePassword") : t("showPassword")}
              >
                {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {errors.new_password && (
              <p className="text-xs text-[#8E2A22]" role="alert">
                {errors.new_password.message}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirm_password" className="text-[13px] font-medium text-[#10202D]">
              {t("confirmLabel")}
            </Label>
            <div className="relative">
              <Input
                id="confirm_password"
                type={showConfirm ? "text" : "password"}
                autoComplete="new-password"
                placeholder={t("confirmPlaceholder")}
                disabled={isSubmitting}
                aria-invalid={!!errors.confirm_password}
                className={errors.confirm_password ? "pe-10 border-[#B3392F]" : "pe-10"}
                {...register("confirm_password")}
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                disabled={isSubmitting}
                className="absolute end-3 top-1/2 -translate-y-1/2 text-[#5F6C79] hover:text-[#10202D]"
                aria-label={showConfirm ? t("hidePassword") : t("showPassword")}
              >
                {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {errors.confirm_password && (
              <p className="text-xs text-[#8E2A22]" role="alert">
                {errors.confirm_password.message}
              </p>
            )}
          </div>

          <p className="text-xs text-[#5F6C79] text-start pt-1">
            {t("sessionNotice")}
          </p>

          <Button
            type="submit"
            disabled={isSubmitting}
            className="h-10 w-full bg-[#10202D] hover:bg-[#1B3345] text-[#F7F7F7] font-semibold mt-2"
          >
            {isSubmitting ? (
              <>
                <Spinner size="sm" className="me-2 text-[#F7F7F7]" />
                <span>{t("submitting")}</span>
              </>
            ) : (
              <span>{t("submitButton")}</span>
            )}
          </Button>
        </form>
      </Card>
    </div>
  );
}
