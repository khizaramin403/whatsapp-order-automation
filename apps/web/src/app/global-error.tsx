"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-[#F7F7F7] p-6 text-[#10202D]">
        <div className="max-w-md rounded-xl border border-[#E2E5E9] bg-[#FFFFFF] p-6 text-center">
          <h2 className="text-lg font-semibold">Something went wrong</h2>
          <p className="mt-2 text-sm text-[#4A5865]">
            An unexpected error occurred. Please try reloading the page.
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-lg bg-[#10202D] px-4 text-sm font-semibold text-[#F7F7F7]"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
