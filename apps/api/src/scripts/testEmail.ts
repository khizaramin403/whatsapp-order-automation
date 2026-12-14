import { z } from "zod";
import { env } from "../config/env";
import { mailClient, maskEmailAddress } from "../email/mailClient";
import { renderTestEmail } from "../email/templates";

async function main(): Promise<void> {
  const rawAddress = process.argv[2]?.trim();
  const parsed = z.string().email().safeParse(rawAddress);

  if (!parsed.success) {
    console.error("Usage: pnpm --filter @app/api email:test <recipient@example.com>");
    process.exit(1);
  }

  if (!mailClient.isConfigured()) {
    console.error(
      "SMTP is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, and MAIL_FROM in apps/api/.env."
    );
    process.exit(1);
  }

  const language = process.argv[3] || "en";
  const rendered = renderTestEmail({
    language,
    hotelName: "Grand Continental Hotel & Suites",
    appBaseUrl: env.APP_BASE_URL,
  });

  const result = await mailClient.sendMail({
    to: parsed.data,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  });

  console.log(
    `Test email sent to ${maskEmailAddress(parsed.data)} (messageId=${result.messageId ?? "n/a"})`
  );
}

main().catch((err) => {
  console.error("Failed to send test email:", err instanceof Error ? err.message : err);
  process.exit(1);
});
