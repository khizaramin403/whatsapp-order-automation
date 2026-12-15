import crypto from "crypto";
import { Job, UnrecoverableError, Worker } from "bullmq";
import { env } from "../config/env";
import { runWithLogContext } from "../config/requestContext";
import { captureExhaustedJobException } from "../config/sentry";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import {
  IMailClient,
  isPermanentSmtpError,
  mailClient,
  maskEmailAddress,
} from "../email/mailClient";
import { renderDailySummaryEmail, renderNewOrderEmail } from "../email/templates";
import { getDateKeyInTimezone } from "../email/timezoneDate";
import { emailRepository, EmailRepository } from "../repositories/email.repository";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";
import {
  EMAIL_QUEUE,
  EmailJobData,
  enqueueDailySummaryEmail,
} from "./email.queue";

export interface ProcessEmailDeps {
  repository?: EmailRepository;
  mailer?: IMailClient;
  appBaseUrl?: string;
  enqueueDailySummary?: (restaurantId: string, dateKey: string) => Promise<string>;
  now?: () => Date;
}

export interface ProcessEmailResult {
  sent: boolean;
  skippedReason?: string;
}

async function sendWithRetryClassification(
  mailer: IMailClient,
  payload: { to: string; subject: string; html: string; text: string },
  meta: { restaurantId: string; kind: string; orderId?: string; dateKey?: string }
): Promise<void> {
  try {
    await mailer.sendMail(payload);
  } catch (err) {
    const maskedTo = maskEmailAddress(payload.to);
    if (isPermanentSmtpError(err)) {
      logger.error(
        {
          ...meta,
          recipient: maskedTo,
          error: sanitizeErrorForLog(err),
        },
        "Permanent SMTP failure; email will not be retried"
      );
      throw new UnrecoverableError("Permanent SMTP delivery error");
    }

    logger.warn(
      {
        ...meta,
        recipient: maskedTo,
        error: sanitizeErrorForLog(err),
      },
      "Transient SMTP failure; retrying email job"
    );
    throw err;
  }
}

export async function processEmailJob(
  data: EmailJobData,
  deps: ProcessEmailDeps = {}
): Promise<ProcessEmailResult> {
  const repository = deps.repository ?? emailRepository;
  const mailer = deps.mailer ?? mailClient;
  const appBaseUrl = deps.appBaseUrl ?? env.APP_BASE_URL;

  if (data.kind === "daily-summary-trigger") {
    const hotels = await repository.findActiveHotelsForDailySummary();
    const hotel = hotels.find((h) => h.id === data.restaurantId);
    if (!hotel || !hotel.daily_summary_email) {
      return { sent: false, skippedReason: "disabled" };
    }

    const currentDate = deps.now ? deps.now() : new Date();
    const dateKey = getDateKeyInTimezone(currentDate, hotel.timezone);
    const enqueueFn = deps.enqueueDailySummary ?? enqueueDailySummaryEmail;
    await enqueueFn(hotel.id, dateKey);
    return { sent: false, skippedReason: "triggered_daily_job" };
  }

  if (!mailer.isConfigured()) {
    logger.debug(
      { kind: data.kind, restaurantId: data.restaurantId },
      "Skipping email job because SMTP is not configured"
    );
    return { sent: false, skippedReason: "smtp_not_configured" };
  }

  if (data.kind === "new-order") {
    return runWithTenantIfAbsent(data.restaurantId, async () => {
      const ctx = await repository.getNewOrderEmailContext(data.restaurantId, data.orderId);
      if (!ctx) {
        return { sent: false, skippedReason: "not_found" };
      }

      if (!ctx.restaurant.emailNotifications || !ctx.owner.emailOnNewOrder) {
        return { sent: false, skippedReason: "disabled" };
      }

      const toAddress = ctx.restaurant.notificationEmail?.trim() || ctx.owner.email;
      const rendered = renderNewOrderEmail({
        language: ctx.owner.language || ctx.restaurant.defaultLanguage,
        hotelName: ctx.restaurant.name,
        currency: ctx.restaurant.currency,
        orderId: ctx.order.id,
        orderNumber: ctx.order.number,
        customerName: ctx.order.customerName,
        orderType: ctx.order.type,
        paymentMethod: ctx.order.paymentMethod,
        screenshotReceived: ctx.order.screenshotReceived,
        totalMinor: ctx.order.total,
        items: ctx.order.items,
        appBaseUrl,
      });

      await sendWithRetryClassification(
        mailer,
        {
          to: toAddress,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
        },
        {
          restaurantId: data.restaurantId,
          kind: data.kind,
          orderId: data.orderId,
        }
      );

      return { sent: true };
    });
  }

  // daily-summary
  return runWithTenantIfAbsent(data.restaurantId, async () => {
    const summaryCtx = await repository.getDailySummaryContext(data.restaurantId, data.dateKey);
    if (!summaryCtx) {
      return { sent: false, skippedReason: "not_found" };
    }

    if (!summaryCtx.restaurant.dailySummaryEmail || !summaryCtx.owner.dailySummary) {
      return { sent: false, skippedReason: "disabled" };
    }

    if (summaryCtx.totalOrdersAll === 0) {
      return { sent: false, skippedReason: "no_orders" };
    }

    const toAddress = summaryCtx.restaurant.notificationEmail?.trim() || summaryCtx.owner.email;
    const rendered = renderDailySummaryEmail({
      language: summaryCtx.owner.language || summaryCtx.restaurant.defaultLanguage,
      hotelName: summaryCtx.restaurant.name,
      currency: summaryCtx.restaurant.currency,
      dateKey: data.dateKey,
      ordersCount: summaryCtx.ordersCount,
      totalSalesMinor: summaryCtx.totalSalesMinor,
      averageOrderValueMinor: summaryCtx.averageOrderValueMinor,
      codCount: summaryCtx.codCount,
      codSalesMinor: summaryCtx.codSalesMinor,
      onlineCount: summaryCtx.onlineCount,
      onlineSalesMinor: summaryCtx.onlineSalesMinor,
      cancelledOrRejectedCount: summaryCtx.cancelledOrRejectedCount,
      topItems: summaryCtx.topItems,
      appBaseUrl,
    });

    await sendWithRetryClassification(
      mailer,
      {
        to: toAddress,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      },
      {
        restaurantId: data.restaurantId,
        kind: data.kind,
        dateKey: data.dateKey,
      }
    );

    return { sent: true };
  });
}

export function createEmailWorker(concurrency = 5): Worker<EmailJobData> {
  const worker = new Worker<EmailJobData>(
    EMAIL_QUEUE,
    async (job: Job<EmailJobData>) =>
      runWithLogContext(
        {
          requestId: job.data.requestId ?? String(job.id ?? crypto.randomUUID()),
          restaurantId: job.data.restaurantId,
        },
        () => processEmailJob(job.data)
      ),
    {
      connection: getBullMqConnectionOptions(),
      concurrency,
    }
  );

  worker.on("failed", (job, err) => {
    runWithLogContext(
      {
        requestId: job?.data?.requestId ?? (job?.id ? String(job.id) : undefined),
        restaurantId: job?.data?.restaurantId,
      },
      () => {
        logger.error(
          {
            jobId: job?.id,
            kind: job?.data?.kind,
            restaurantId: job?.data?.restaurantId,
            attemptsMade: job?.attemptsMade,
            error: sanitizeErrorForLog(err),
          },
          "Email job failed"
        );
        captureExhaustedJobException(EMAIL_QUEUE, job, err);
      }
    );
  });

  return worker;
}
