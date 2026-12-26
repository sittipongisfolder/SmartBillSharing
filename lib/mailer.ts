import nodemailer from 'nodemailer';
import { EMAIL_VERIFICATION_TTL_HOURS } from '@/lib/emailVerification';
import { getPasswordResetExpiryMinutes, resolveAppUrl } from '@/lib/passwordReset';

type MailOptions = {
  to: string;
  subject: string;
  html: string;
  text: string;
};

function getSmtpConfig() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM;
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;

  if (!host || !user || !pass || !from) {
    return null;
  }

  return {
    host,
    port,
    secure,
    from,
    auth: {
      user,
      pass,
    },
  };
}

/** Whether email can be sent at all, so a caller can refuse before writing a token. */
export function isEmailConfigured(): boolean {
  return getSmtpConfig() !== null;
}

/**
 * nodemailer waits minutes for a server that does not answer, longer than a
 * function may run. Careful guesses, not measured. The wait for the name lookup
 * is within connectionTimeout; socketTimeout is for silence, not the whole mail.
 */
const TIMEOUTS_MS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 };

async function sendMail(options: MailOptions) {
  const smtpConfig = getSmtpConfig();

  if (!smtpConfig) {
    console.warn('SMTP is not configured. Email was not sent.');
    // The preview holds a link that is a credential: print it for local
    // development only, never into a deployment's logs.
    if (process.env.NODE_ENV !== 'production') {
      console.info(`Email preview for ${options.to}:\n${options.text}`);
    }
    return { delivered: false };
  }

  const transporter = nodemailer.createTransport({
    host: smtpConfig.host,
    port: smtpConfig.port,
    secure: smtpConfig.secure,
    auth: smtpConfig.auth,
    ...TIMEOUTS_MS,
  });

  await transporter.sendMail({
    from: smtpConfig.from,
    // An object, not text: text is read as a list, and "a,b@example.com" would go to b@example.com.
    to: { name: '', address: options.to },
    subject: options.subject,
    html: options.html,
    text: options.text,
  });

  return { delivered: true };
}

export async function sendPasswordResetEmail(args: { to: string; name?: string; resetUrl: string }) {
  const greetingName = args.name?.trim() || 'there';
  const expiryMinutes = getPasswordResetExpiryMinutes();

  const subject = 'Reset your Smart Bill password';
  const text = [
    `Hello ${greetingName},`,
    '',
    'We received a request to reset your Smart Bill password.',
    `Open this link within ${expiryMinutes} minutes:`,
    args.resetUrl,
    '',
    'If you did not request this, you can ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1f2937;max-width:560px;margin:0 auto;padding:24px;">
      <h2 style="margin:0 0 16px;color:#ea580c;">Reset your password</h2>
      <p style="margin:0 0 16px;">Hello ${greetingName},</p>
      <p style="margin:0 0 16px;">We received a request to reset your Smart Bill password.</p>
      <p style="margin:0 0 24px;">Click the button below within ${expiryMinutes} minutes to set a new password.</p>
      <p style="margin:0 0 24px;">
        <a href="${args.resetUrl}" style="display:inline-block;background:#fb8c00;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:12px;font-weight:700;">Reset Password</a>
      </p>
      <p style="margin:0 0 12px;word-break:break-all;">If the button does not work, open this link:<br />${args.resetUrl}</p>
      <p style="margin:0;">If you did not request this, you can ignore this email.</p>
    </div>
  `;

  return sendMail({ to: args.to, subject, html, text });
}

const HTML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ENTITIES[c]);

/**
 * The link that creates the account. Anyone can type another person's address,
 * so the mail shows the name and the end of the account number the form had:
 * the reader can tell whether it is theirs.
 */
export async function sendRegistrationConfirmEmail(args: { to: string; name: string; bankAccountNumber: string; confirmUrl: string }) {
  // What a stranger typed must not add lines or HTML to the mail.
  const name = args.name.replace(/\s+/g, ' ').trim();
  const accountEnd = args.bankAccountNumber.slice(-4);

  const subject = 'Confirm your email for Smart Bill';
  const intro = 'Someone, probably you, used this address to register for Smart Bill with these details:';
  const ignore = 'If this was not you, ignore this email: no account is created unless the link is confirmed.';
  const text = [
    'Hello,',
    '',
    intro,
    `Name: ${name}`,
    `Bank account ending in: ${accountEnd}`,
    '',
    `To create the account, open this link within ${EMAIL_VERIFICATION_TTL_HOURS} hours and press the button on the page:`,
    args.confirmUrl,
    '',
    ignore,
  ].join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1f2937;max-width:560px;margin:0 auto;padding:24px;">
      <h2 style="margin:0 0 16px;color:#ea580c;">Confirm your email</h2>
      <p style="margin:0 0 16px;">${intro}</p>
      <p style="margin:0 0 16px;">Name: ${escapeHtml(name)}<br />Bank account ending in: ${escapeHtml(accountEnd)}</p>
      <p style="margin:0 0 24px;">To create the account, open the link within ${EMAIL_VERIFICATION_TTL_HOURS} hours and press the button on the page.</p>
      <p style="margin:0 0 24px;">
        <a href="${args.confirmUrl}" style="display:inline-block;background:#fb8c00;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:12px;font-weight:700;">Confirm my email</a>
      </p>
      <p style="margin:0 0 12px;word-break:break-all;">If the button does not work, open this link:<br />${args.confirmUrl}</p>
      <p style="margin:0;">${ignore}</p>
    </div>
  `;

  return sendMail({ to: args.to, subject, html, text });
}

/**
 * For the owner of an address with an account, when somebody registers with it.
 * It takes the address only: anyone can cause this mail, so nothing that was
 * typed may be in it, and it says nothing about the account.
 */
export async function sendAddressAlreadyRegisteredEmail(args: { to: string }) {
  const signInUrl = `${resolveAppUrl()}/login`;
  const resetUrl = `${resolveAppUrl()}/forgot-password`;

  const subject = 'You already have a Smart Bill account';
  const intro = 'Someone, probably you, tried to register for Smart Bill with this address. It already has an account, so no new one was made and the form was not kept.';
  const ignore = 'If this was not you, ignore this email: nothing about your account has changed.';
  const text = [
    'Hello,',
    '',
    intro,
    '',
    'To use your account, sign in here:',
    signInUrl,
    '',
    'Forgot it? Ask for a link to set a new one:',
    resetUrl,
    '',
    ignore,
  ].join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1f2937;max-width:560px;margin:0 auto;padding:24px;">
      <h2 style="margin:0 0 16px;color:#ea580c;">You already have an account</h2>
      <p style="margin:0 0 16px;">${intro}</p>
      <p style="margin:0 0 24px;">To use your account, sign in here.</p>
      <p style="margin:0 0 24px;">
        <a href="${signInUrl}" style="display:inline-block;background:#fb8c00;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:12px;font-weight:700;">Sign in</a>
      </p>
      <p style="margin:0 0 16px;word-break:break-all;">If the button does not work, open this link:<br />${signInUrl}</p>
      <p style="margin:0 0 16px;word-break:break-all;">Forgot your password? Ask for a link to set a new one:<br /><a href="${resetUrl}">${resetUrl}</a></p>
      <p style="margin:0;">${ignore}</p>
    </div>
  `;

  return sendMail({ to: args.to, subject, html, text });
}

/**
 * The link that marks an older account's address as verified. The address may be
 * made up and belong to a stranger, so the mail says nothing about the account.
 */
export async function sendEmailConfirmEmail(args: { to: string; confirmUrl: string }) {
  const subject = 'Verify your email for Smart Bill';
  const intro = 'The owner of a Smart Bill account with this address asked for this email, to verify the address.';
  const ignore = 'If this was not you, ignore this email and do not press the button.';
  const text = [
    'Hello,',
    '',
    intro,
    `If it is your account, open this link within ${EMAIL_VERIFICATION_TTL_HOURS} hours and press the button on the page:`,
    args.confirmUrl,
    '',
    ignore,
  ].join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#1f2937;max-width:560px;margin:0 auto;padding:24px;">
      <h2 style="margin:0 0 16px;color:#ea580c;">Verify your email</h2>
      <p style="margin:0 0 16px;">${intro}</p>
      <p style="margin:0 0 24px;">If it is your account, open the link within ${EMAIL_VERIFICATION_TTL_HOURS} hours and press the button on the page.</p>
      <p style="margin:0 0 24px;">
        <a href="${args.confirmUrl}" style="display:inline-block;background:#fb8c00;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:12px;font-weight:700;">Verify my email</a>
      </p>
      <p style="margin:0 0 12px;word-break:break-all;">If the button does not work, open this link:<br />${args.confirmUrl}</p>
      <p style="margin:0;">${ignore}</p>
    </div>
  `;

  return sendMail({ to: args.to, subject, html, text });
}
