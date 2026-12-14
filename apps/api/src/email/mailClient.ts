import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { env } from "../config/env";

export interface SendMailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface SendMailResult {
  messageId?: string;
}

export interface IMailClient {
  isConfigured(): boolean;
  sendMail(input: SendMailInput): Promise<SendMailResult>;
}

const PERMANENT_SMTP_CODES = new Set(["EAUTH", "EENVELOPE", "ENOAUTH", "EINVALID"]);

/**
 * Classifies SMTP/nodemailer errors: 5xx SMTP responses and auth/envelope errors are permanent
 * and should not be retried by BullMQ.
 */
export function isPermanentSmtpError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;

  const record = err as { code?: unknown; responseCode?: unknown };
  if (typeof record.responseCode === "number" && record.responseCode >= 500 && record.responseCode < 600) {
    return true;
  }
  if (typeof record.code === "string" && PERMANENT_SMTP_CODES.has(record.code)) {
    return true;
  }
  return false;
}

export function maskEmailAddress(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0) return "***";
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  return `${local[0]}***@${domain}`;
}

export class NodemailerMailClient implements IMailClient {
  private transporter: Transporter | null = null;

  isConfigured(): boolean {
    return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD && env.MAIL_FROM);
  }

  private getTransporter(): Transporter {
    if (!this.isConfigured()) {
      throw new Error("SMTP environment variables (SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_FROM) are not configured");
    }

    if (!this.transporter) {
      const nm =
        (nodemailer as unknown as { default?: typeof nodemailer }).default ?? nodemailer;
      this.transporter = nm.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465,
        auth: {
          user: env.SMTP_USER,
          pass: env.SMTP_PASSWORD,
        },
      });
    }

    return this.transporter;
  }

  async sendMail(input: SendMailInput): Promise<SendMailResult> {
    const transporter = this.getTransporter();
    const info = await transporter.sendMail({
      from: env.MAIL_FROM,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });

    return {
      messageId: typeof info.messageId === "string" ? info.messageId : undefined,
    };
  }
}

export const mailClient = new NodemailerMailClient();
