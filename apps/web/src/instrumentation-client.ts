import * as Sentry from "@sentry/nextjs";
import { scrubWebSentryEvent } from "@/lib/sentry-scrub";

const clientDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (clientDsn && clientDsn.trim() !== "") {
  Sentry.init({
    dsn: clientDsn,
    environment: process.env.NODE_ENV,
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.05 : 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend(event) {
      return scrubWebSentryEvent(event as unknown as Record<string, unknown>) as unknown as typeof event;
    },
  });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
