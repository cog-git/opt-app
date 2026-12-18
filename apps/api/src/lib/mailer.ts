import nodemailer, { type Transporter } from 'nodemailer';

const FROM = process.env.MAIL_FROM ?? 'OPT Systems <info@optsystemsltd.com>';

// Built lazily (not at import time) so missing SMTP config never breaks server
// boot — it only matters when an email actually needs sending.
let transporter: Transporter | null | undefined;

function getTransporter(): Transporter | null {
  if (transporter !== undefined) return transporter;
  const host = process.env.SMTP_HOST;
  if (!host) {
    transporter = null;
    return transporter;
  }
  transporter = nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
  });
  return transporter;
}

export interface InviteEmailInput {
  to: string;
  contactName: string;
  org: string;
  acceptUrl: string;
}

/**
 * Sends the "set up your login" email for a freshly created organisation. If
 * SMTP isn't configured (e.g. local dev), logs the invite link instead of
 * throwing — org creation itself should never fail for lack of mail config.
 */
export async function sendInviteEmail(input: InviteEmailInput): Promise<void> {
  const subject = `Set up your OPT Systems login for ${input.org}`;
  const text =
    `Hi ${input.contactName},\n\n` +
    `${input.org} has just been set up on OPT Systems. Follow the link below to create your password and sign in:\n\n` +
    `${input.acceptUrl}\n\n` +
    `This link expires in 7 days.\n\n` +
    `— OPT Systems\n${FROM}`;

  const t = getTransporter();
  if (!t) {
    console.warn(`[mailer] SMTP not configured — invite link for ${input.to}: ${input.acceptUrl}`);
    return;
  }
  await t.sendMail({ from: FROM, to: input.to, subject, text });
}

export interface PasswordResetEmailInput {
  to: string;
  displayName: string;
  resetUrl: string;
}

/**
 * Sends the "reset your password" email for the forgot-password flow. If
 * SMTP isn't configured (e.g. local dev), logs the reset link instead of
 * throwing — this route must never fail for lack of mail config.
 */
export async function sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void> {
  const subject = 'Reset your OPT Systems password';
  const text =
    `Hi ${input.displayName},\n\n` +
    `We received a request to reset your OPT Systems password. Follow the link below to choose a new one:\n\n` +
    `${input.resetUrl}\n\n` +
    `This link expires in 1 hour. If you didn't request this, you can safely ignore this email.\n\n` +
    `— OPT Systems\n${FROM}`;

  const t = getTransporter();
  if (!t) {
    console.warn(`[mailer] SMTP not configured — password reset link for ${input.to}: ${input.resetUrl}`);
    return;
  }
  await t.sendMail({ from: FROM, to: input.to, subject, text });
}

export interface TimesheetReportAttachment {
  filename: string;
  content: Buffer;
}

export interface TimesheetReportEmailInput {
  to: string[];
  org: string;
  periodLabel: string;
  attachments: TimesheetReportAttachment[];
}

/**
 * Sends a scheduled timesheet report. Each person gets their own Excel file
 * (per Ryan's request — one workbook per person, not one combined
 * multi-sheet workbook), but recipients still get a single email per
 * schedule run with every person's file attached, rather than one email per
 * person — nodemailer's attachments array already supports many files on
 * one message, so this keeps the existing one-email-per-run cadence intact.
 * If SMTP isn't configured (e.g. local dev), logs and skips — a scheduled
 * run should never throw for lack of mail config, since the poller would
 * otherwise retry it forever.
 */
export async function sendTimesheetReportEmail(input: TimesheetReportEmailInput): Promise<void> {
  const subject = `${input.org} timesheet report — ${input.periodLabel}`;
  const text =
    input.attachments.length > 0
      ? `Attached is the ${input.org} timesheet report for ${input.periodLabel}: one Excel file per ` +
        `person who clocked in during this period (${input.attachments.length} ` +
        `${input.attachments.length === 1 ? 'person' : 'people'}).\n\n— OPT Systems\n${FROM}`
      : `No one clocked in at ${input.org} during ${input.periodLabel}, so there's no timesheet report to attach.\n\n` +
        `— OPT Systems\n${FROM}`;

  const t = getTransporter();
  if (!t) {
    console.warn(`[mailer] SMTP not configured — skipped timesheet report for ${input.to.join(', ')}`);
    return;
  }
  await t.sendMail({
    from: FROM,
    to: input.to,
    subject,
    text,
    attachments: input.attachments.map((a) => ({ filename: a.filename, content: a.content })),
  });
}
