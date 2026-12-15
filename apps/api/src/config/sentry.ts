import * as Sentry from "@sentry/node";
import { env } from "./env";
import { getLogContext } from "./requestContext";
import { getTenantContext } from "./tenantContext";
import { maskSensitiveText, scrubSensitiveValue } from "../utils/mask";

let sentryInitialized = false;

export interface SentryCaptureMeta {
  restaurantId?: string;
  userId?: string;
  role?: string;
  requestId?: string;
  source?: string;
  extra?: Record<string, unknown>;
}

/**
 * Scrubs all personal data and secrets (phone numbers, addresses, message text bodies,
 * tokens, cookies, headers, and user emails/IPs) from a Sentry event before transmission.
 */
export function scrubSentryEvent<T extends Record<string, unknown>>(event: T): T {
  const scrubbed: Record<string, unknown> = { ...event };

  if (typeof scrubbed.message === "string") {
    scrubbed.message = maskSensitiveText(scrubbed.message);
  }

  if (scrubbed.user && typeof scrubbed.user === "object") {
    const rawUser = scrubbed.user as Record<string, unknown>;
    scrubbed.user = rawUser.id !== undefined ? { id: String(rawUser.id) } : undefined;
  }

  if (scrubbed.request && typeof scrubbed.request === "object") {
    const reqObj = { ...(scrubbed.request as Record<string, unknown>) };
    delete reqObj.cookies;
    if (reqObj.headers && typeof reqObj.headers === "object") {
      reqObj.headers = scrubSensitiveValue(reqObj.headers, { scrubPiiTextKeys: true });
    }
    if (reqObj.data !== undefined) {
      reqObj.data = scrubSensitiveValue(reqObj.data, { scrubPiiTextKeys: true });
    }
    if (typeof reqObj.query_string === "string") {
      reqObj.query_string = maskSensitiveText(reqObj.query_string);
    }
    scrubbed.request = reqObj;
  }

  if (scrubbed.exception && typeof scrubbed.exception === "object") {
    const exc = scrubbed.exception as { values?: Array<Record<string, unknown>> };
    if (Array.isArray(exc.values)) {
      scrubbed.exception = {
        ...exc,
        values: exc.values.map((val) => ({
          ...val,
          ...(typeof val.value === "string" ? { value: maskSensitiveText(val.value) } : {}),
        })),
      };
    }
  }

  if (Array.isArray(scrubbed.breadcrumbs)) {
    scrubbed.breadcrumbs = scrubbed.breadcrumbs.map((crumb) =>
      scrubSensitiveValue(crumb, { scrubPiiTextKeys: true })
    );
  }

  if (scrubbed.extra && typeof scrubbed.extra === "object") {
    scrubbed.extra = scrubSensitiveValue(scrubbed.extra, { scrubPiiTextKeys: true });
  }

  if (scrubbed.contexts && typeof scrubbed.contexts === "object") {
    scrubbed.contexts = scrubSensitiveValue(scrubbed.contexts, { scrubPiiTextKeys: true });
  }

  if (scrubbed.tags && typeof scrubbed.tags === "object") {
    scrubbed.tags = scrubSensitiveValue(scrubbed.tags, { scrubPiiTextKeys: true });
  }

  return scrubbed as T;
}

export function isSentryEnabled(): boolean {
  return Boolean(env.SENTRY_DSN && env.SENTRY_DSN.trim().length > 0);
}

export function initSentry(): boolean {
  if (sentryInitialized || !isSentryEnabled()) {
    return sentryInitialized;
  }

  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    tracesSampleRate: env.NODE_ENV === "test" ? 0 : env.SENTRY_TRACES_SAMPLE_RATE,
    beforeSend(event) {
      return scrubSentryEvent(event as unknown as Record<string, unknown>) as unknown as typeof event;
    },
  });

  sentryInitialized = true;
  return true;
}

export function captureApiException(err: unknown, meta: SentryCaptureMeta = {}): string | null {
  if (!sentryInitialized) {
    return null;
  }

  const logCtx = getLogContext();
  const tenantCtx = getTenantContext();
  const restaurantId = meta.restaurantId ?? logCtx.restaurantId ?? tenantCtx?.restaurantId;
  const role = meta.role ?? logCtx.role;
  const requestId = meta.requestId ?? logCtx.requestId;
  const userId = meta.userId ?? logCtx.userId;

  return Sentry.withScope((scope) => {
    if (restaurantId) scope.setTag("restaurantId", restaurantId);
    if (role) scope.setTag("role", role);
    if (requestId) scope.setTag("requestId", requestId);
    if (meta.source) scope.setTag("source", meta.source);
    if (userId) scope.setUser({ id: userId });

    if (meta.extra) {
      scope.setExtras(
        scrubSensitiveValue(meta.extra, { scrubPiiTextKeys: true }) as Record<string, unknown>
      );
    }

    return Sentry.captureException(err);
  });
}

export async function flushSentry(timeoutMs = 2000): Promise<boolean> {
  if (!sentryInitialized) {
    return true;
  }
  return Sentry.flush(timeoutMs);
}

/**
 * Reports a failed BullMQ job to Sentry only once retries are exhausted (or when UnrecoverableError is thrown).
 */
export function captureExhaustedJobException(
  queueName: string,
  job:
    | {
        id?: string;
        attemptsMade?: number;
        opts?: { attempts?: number };
        data?: { restaurantId?: string; requestId?: string };
      }
    | undefined,
  err: Error
): string | null {
  const maxAttempts = job?.opts?.attempts ?? 1;
  const attemptsMade = job?.attemptsMade ?? maxAttempts;
  const isUnrecoverable = err.name === "UnrecoverableError";
  if (!isUnrecoverable && attemptsMade < maxAttempts) {
    return null;
  }

  return captureApiException(err, {
    restaurantId: job?.data?.restaurantId,
    requestId: job?.data?.requestId,
    source: `bullmq:${queueName}`,
    extra: {
      jobId: job?.id,
      attemptsMade,
      maxAttempts,
    },
  });
}
