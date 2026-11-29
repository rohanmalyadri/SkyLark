import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { createDemoToken, DEMO_SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/auth/demo-session";
import { hashPassword } from "@/lib/auth/passwords";
import { systemRepo } from "@/lib/data";
import { memoryStore } from "@/lib/data/memory";
import { passwordContainsEmail, PasswordResetRequestSchema, PasswordResetSchema } from "@/lib/domain/schemas";
import type { User } from "@/lib/domain/types";
import { isDemoMode, mailerConfigured, serverEnv } from "@/lib/env";
import { AppError, fieldErrors } from "@/lib/infra/errors";
import { logger } from "@/lib/infra/logger";
import { sendMail } from "@/lib/infra/mailer";
import { rateLimit } from "@/lib/infra/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createSessionClient } from "@/lib/supabase/server";
import { signInMethodsForEmail } from "./auth";
import { audit } from "./audit";

/**
 * Forgot-password flow.
 *
 * Supabase's built-in mailer only reaches project team members, so the app sends the reset email
 * itself over SMTP (the same Gmail sender as email verification). In Supabase mode the link carries
 * a recovery token from `auth.admin.generateLink`, which Supabase checks, expires (1 hour by
 * default) and allows only once. The link points at our own /reset-password page, so no Supabase
 * redirect allow-list entry is needed. The token is only used when the new password is submitted,
 * never on page load, so mail scanners that open links can't burn it.
 */

export const RESET_LINK_TTL_MINUTES = 60;
/** After a recovery token is used, the same browser may finish choosing a password for this long. */
const GRANT_TTL_SECONDS = 15 * 60;
const GRANT_COOKIE = "skylark_pw_reset";

export const RESET_LINK_EXPIRED = "reset_link_expired";

export type ResetRequestResult =
  /** An email went out (or, past the lookup limit, might have: the message stays the same). */
  | { status: "sent"; email: string }
  | { status: "no_account"; email: string }
  /** The account signs in with Google only and has no password to reset. */
  | { status: "use_google"; email: string };

/* ---------- demo mode: tokens live in process memory ---------- */

interface DemoToken {
  userId: string;
  expiresAt: number;
}
const g = globalThis as unknown as { __resetTokens?: Map<string, DemoToken> };
const demoTokens = (g.__resetTokens ??= new Map());
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/* ---------- request a link ---------- */

/**
 * Emails a reset link to a password account. Unknown emails and Google-only accounts get a specific
 * answer, like sign-in does, until the per-IP lookup limit is reached; after that every answer is
 * "sent" and nothing reveals whether an account exists.
 */
export async function requestPasswordReset(input: unknown, ip: string): Promise<ResetRequestResult> {
  await rateLimit("auth", ip);
  const { email } = PasswordResetRequestSchema.parse(input);

  let methods: string[] | null;
  let canReveal = true;
  try {
    await rateLimit("accountLookup", ip);
  } catch {
    canReveal = false;
  }
  try {
    methods = await signInMethodsForEmail(email);
  } catch (err) {
    logger.error("password_reset.lookup_failed", { error: err });
    throw new AppError("internal", "We couldn't start the reset just now. Please try again in a minute.");
  }

  if (methods === null) return canReveal ? { status: "no_account", email } : { status: "sent", email };
  if (!methods.includes("email")) return canReveal && methods.includes("google") ? { status: "use_google", email } : { status: "sent", email };

  const user = await systemRepo().getUserByEmail(email);
  if (!user) return { status: "sent", email };

  if (!isDemoMode() && !mailerConfigured()) {
    throw new AppError("internal", "Password reset emails aren't switched on yet. Please message us from the contact page and we'll help.");
  }
  await rateLimit("passwordReset", email);

  const link = await createResetLink(user);
  if (mailerConfigured()) {
    await sendMail(resetEmail(user, link));
  } else {
    // Demo mode without SMTP: the link goes to the server log so the flow can still be tried locally.
    logger.info("password_reset.demo_link", { email: user.email, link });
  }
  await audit(user, "auth.password_reset_requested", "user", user.id);
  return { status: "sent", email };
}

async function createResetLink(user: User): Promise<string> {
  const site = serverEnv().siteUrl;
  let token: string;
  if (isDemoMode()) {
    token = randomBytes(32).toString("base64url");
    demoTokens.set(sha256(token), { userId: user.id, expiresAt: Date.now() + RESET_LINK_TTL_MINUTES * 60_000 });
  } else {
    const { data, error } = await createAdminClient().auth.admin.generateLink({ type: "recovery", email: user.email });
    if (error || !data.properties?.hashed_token) {
      logger.error("password_reset.generate_link_failed", { error });
      if (error && /seconds|rate/i.test(error.message)) throw new AppError("rate_limited", "Please wait a minute before asking for another link.");
      throw new AppError("internal", "We couldn't create a reset link just now. Please try again in a minute.");
    }
    token = data.properties.hashed_token;
  }
  return `${site}/reset-password?${new URLSearchParams({ token })}`;
}

/* ---------- choose a new password ---------- */

/**
 * Checks the reset token and sets the new password, leaving the person signed in on this device.
 * Supabase mode also signs out the account's other sessions.
 */
export async function completePasswordReset(input: unknown, ip: string): Promise<User> {
  await rateLimit("auth", ip);
  const { token, password } = PasswordResetSchema.parse(input);
  return isDemoMode() ? completeDemo(token, password) : completeSupabase(token, password);
}

const expired = () =>
  new AppError("validation", "This reset link has expired or was already used. Ask for a new one below.", { reason: RESET_LINK_EXPIRED });

async function completeDemo(token: string, password: string): Promise<User> {
  const key = sha256(token);
  const entry = demoTokens.get(key);
  if (!entry || entry.expiresAt <= Date.now()) throw expired();
  const repo = systemRepo();
  const user = await repo.getUser(entry.userId);
  if (!user) throw expired();
  if (passwordContainsEmail(password, user.email)) throw fieldErrors({ password: "Don't use your email address in your password" });

  memoryStore().passwords.set(user.id, await hashPassword(password));
  demoTokens.delete(key);
  const updated = await markVerified(user);
  (await cookies()).set(DEMO_SESSION_COOKIE, createDemoToken(user.id, serverEnv().sessionSecret), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  await audit(user, "auth.password_reset", "user", user.id);
  return updated;
}

async function completeSupabase(token: string, password: string): Promise<User> {
  const supabase = await createSessionClient();
  const jar = await cookies();

  // A recovery token works once. If this browser already used it (and the password was then
  // rejected), a short-lived signed grant lets the person try another password without a new link.
  let userId = readGrant(jar.get(GRANT_COOKIE)?.value);
  if (userId) {
    const { data } = await supabase.auth.getUser();
    if (data.user?.id !== userId) userId = null;
  }
  if (!userId) {
    const { data, error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: token });
    if (error || !data.user) throw expired();
    userId = data.user.id;
    jar.set(GRANT_COOKIE, makeGrant(userId), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: GRANT_TTL_SECONDS });
  }

  const user = await systemRepo().getUser(userId);
  if (!user) throw expired();
  if (passwordContainsEmail(password, user.email)) throw fieldErrors({ password: "Don't use your email address in your password" });

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (error.code === "same_password" || /different from the old/i.test(error.message)) {
      throw fieldErrors({ password: "That's your current password. Choose a new one, or go back and sign in with it." });
    }
    if (error.code === "weak_password") throw fieldErrors({ password: error.message });
    logger.error("password_reset.update_failed", { error });
    throw new AppError("internal", "We couldn't save your new password. Please try again.");
  }

  jar.delete(GRANT_COOKIE);
  // Anyone else signed in to this account (perhaps the reason for the reset) is signed out.
  await supabase.auth.signOut({ scope: "others" }).catch(() => undefined);
  const updated = await markVerified(user);
  await audit(user, "auth.password_reset", "user", user.id);
  return updated;
}

/** Opening the emailed link proves the person controls the address. */
async function markVerified(user: User): Promise<User> {
  if (user.emailVerifiedAt) return user;
  try {
    return await systemRepo().updateUser(user.id, { emailVerifiedAt: new Date().toISOString() });
  } catch (err) {
    logger.warn("password_reset.mark_verified_failed", { error: err });
    return user;
  }
}

/* ---------- grant cookie ---------- */

const sign = (payload: string) => createHmac("sha256", serverEnv().sessionSecret).update(`pw-reset:${payload}`).digest("base64url");

function makeGrant(userId: string) {
  const payload = `${userId}.${Math.floor(Date.now() / 1000) + GRANT_TTL_SECONDS}`;
  return `${payload}.${sign(payload)}`;
}

function readGrant(value: string | undefined): string | null {
  if (!value) return null;
  const i = value.lastIndexOf(".");
  if (i < 0) return null;
  const payload = value.slice(0, i);
  const a = Buffer.from(value.slice(i + 1));
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const [userId, exp] = payload.split(".");
  return userId && Number(exp) > Date.now() / 1000 ? userId : null;
}

/* ---------- email ---------- */

function resetEmail(user: User, link: string) {
  const site = serverEnv().siteUrl;
  const first = user.fullName?.split(" ")[0] || "there";
  const text = [
    `Hi ${first},`,
    "",
    "Someone asked to reset the password for your Skylark account. To choose a new password, open this link:",
    "",
    link,
    "",
    `It works once and expires in ${RESET_LINK_TTL_MINUTES} minutes. If you didn't ask for this, you can ignore this email and your password stays the same.`,
    "",
    `Skylark · ${site}`,
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2b2b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border:1px solid #e5e5e5;border-radius:12px;padding:32px">
<tr><td style="font-size:15px;font-weight:600;letter-spacing:-0.01em">Skylark</td></tr>
<tr><td style="padding-top:20px;font-size:14px;line-height:1.6">Hi ${escapeHtml(first)}, someone asked to reset the password for your Skylark account.</td></tr>
<tr><td style="padding:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#2b2b2b;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 20px;border-radius:8px">Choose a new password</a></td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#666">It works once and expires in ${RESET_LINK_TTL_MINUTES} minutes. If you didn't ask for this, you can ignore this email and your password stays the same.</td></tr>
<tr><td style="padding-top:16px;font-size:12px;line-height:1.6;color:#999;word-break:break-all">Button not working? Paste this into your browser:<br>${escapeHtml(link)}</td></tr>
<tr><td style="padding-top:24px;font-size:12px;color:#999"><a href="${site}" style="color:#999">${site.replace(/^https?:\/\//, "")}</a></td></tr>
</table></td></tr></table></body></html>`;
  return { to: user.email, subject: "Reset your Skylark password", text, html };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
