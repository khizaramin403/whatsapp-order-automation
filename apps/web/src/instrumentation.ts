import * as Sentry from "@sentry/nextjs";
import { scrubWebSentryEvent } from "@/lib/sentry-scrub";

const serverDsn = process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN;

export function register(): void {
  if (!serverDsn || serverDsn.trim() === "") {
    return;
  }

  Sentry.init({
    dsn: serverDsn,
    environment: process.env.NODE_ENV,
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.05 : 0,
    beforeSend(event) {
      return scrubWebSentryEvent(event as unknown as Record<string, unknown>) as unknown as typeof event;
    },
  });
}

export const onRequestError = Sentry.captureRequestError;
