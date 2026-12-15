"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import { useTranslations } from "next-intl";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function AppSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const tErrors = useTranslations("errors");
  const tOrders = useTranslations("orders");

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center p-6 text-center">
      <div className="max-w-md rounded-xl border border-[#E2E5E9] bg-[#FFFFFF] p-6 shadow-xs">
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[#F8E4E1] text-[#8E2A22]">
          <CircleAlert className="h-5 w-5" />
        </div>
        <h2 className="text-base font-semibold text-[#10202D]">
          {tErrors("INTERNAL_SERVER_ERROR")}
        </h2>
        <p className="mt-1 text-sm text-[#4A5865]">{tErrors("UNKNOWN")}</p>
        <Button onClick={reset} className="mt-4">
          {tOrders("error.retry")}
        </Button>
      </div>
    </div>
  );
}
