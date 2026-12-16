"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import type { AccountErrorCode } from "@/lib/domain/rewards";
import { customerApiFor } from "@/server/customer";
import { emailReady } from "@/server/email";
import { sendPasswordReset } from "@/server/emails";
import { rateLimit } from "@/server/rate-limit";
import { clientAddress, siteOrigin } from "@/server/request";
import { getStorefrontFresh } from "@/server/storefront";

/**
 * Shopper sign-up, log-in and log-out. Replies are codes, not sentences: the
 * storefront words them in the store's language (dictionary → account.errors).
 */


export type AccountFormState = {
  error?: AccountErrorCode;
  /** Signed up, but the email address must be confirmed before logging in. */
  confirmEmail?: boolean;
  /** What was typed, so a failed attempt keeps it (never the password). */
  values?: { name?: string; email?: string };
  /** "Forgot password": the request was taken (whether or not the account exists). */
  sent?: boolean;
};

const MIN_CUSTOMER_PASSWORD = 8;

/** Only paths on this store: never an open redirect. */
function safeNext(value: FormDataEntryValue | null): string {
  const next = typeof value === "string" ? value : "";
  return /^\/(?!\/)[\w\-/?=&.]*$/.test(next) && !next.startsWith("/admin") ? next : "/account";
}

const signUpSchema = z.object({
  name: z.string().trim().min(1, "name_required").max(80, "name_required"),
  email: z.email("email_invalid").max(200, "email_invalid"),
  password: z.string().min(MIN_CUSTOMER_PASSWORD, "password_short").max(200, "password_short"),
  confirm: z.string().max(200),
});

export async function customerSignUpAction(_previous: AccountFormState, form: FormData): Promise<AccountFormState> {
  const raw = {
    name: String(form.get("name") ?? ""),
    email: String(form.get("email") ?? "").trim(),
    password: String(form.get("password") ?? ""),
    confirm: String(form.get("confirm") ?? ""),
  };
  const values = { name: raw.name, email: raw.email };
  const parsed = signUpSchema.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message as AccountErrorCode, values };
  if (parsed.data.password !== parsed.data.confirm) return { error: "password_mismatch", values };

  const limit = rateLimit(`customer-signup:${await clientAddress()}`, 5, 15 * 60 * 1000);
  if (!limit.ok) return { error: "rate_limited", values };

  const { settings } = await getStorefrontFresh();
  const api = customerApiFor(settings);
  if (!api) return { error: "closed", values };

  const bonus = settings.rewards.enabled ? settings.rewards.signupBonus : 0;
  let result;
  try {
    result = await api.signUp({ ...parsed.data, bonus });
  } catch (error) {
    console.error("[accounts] sign-up failed:", error);
    return { error: "unavailable", values };
  }
  if (!result.ok) {
    const error: AccountErrorCode = result.reason === "weak-password" ? "weak_password" : result.reason;
    return { error, values };
  }
  if (result.needsConfirmation) return { confirmEmail: true, values };
  const next = safeNext(form.get("next"));
  redirect(`${next}${next.includes("?") ? "&" : "?"}welcome=1`);
}

const signInSchema = z.object({
  email: z.email("email_invalid").max(200, "email_invalid"),
  password: z.string().min(1, "invalid").max(200, "invalid"),
});

export async function customerSignInAction(_previous: AccountFormState, form: FormData): Promise<AccountFormState> {
  const email = String(form.get("email") ?? "").trim();
  const values = { email };
  const parsed = signInSchema.safeParse({ email, password: String(form.get("password") ?? "") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message as AccountErrorCode, values };

  const limit = rateLimit(`customer-signin:${await clientAddress()}`, 10, 15 * 60 * 1000);
  if (!limit.ok) return { error: "rate_limited", values };

  const { settings } = await getStorefrontFresh();
  const api = customerApiFor(settings);
  if (!api) return { error: "closed", values };

  let result;
  try {
    result = await api.signIn(parsed.data.email, parsed.data.password);
  } catch (error) {
    console.error("[accounts] log-in failed:", error);
    return { error: "unavailable", values };
  }
  if (!result.ok) return { error: result.reason, values };
  redirect(safeNext(form.get("next")));
}

export async function customerSignOutAction(): Promise<void> {
  const { settings } = await getStorefrontFresh();
  const api = customerApiFor(settings);
  if (api) await api.signOut().catch(() => undefined);
  redirect("/");
}

/* ------------------------------------------------------- forgot password */

const forgotSchema = z.object({ email: z.email("email_invalid").max(200, "email_invalid") });

/**
 * Emails a reset link. The reply is the same whether or not an account
 * exists, so the form can't be used to find out who shops here.
 */
export async function forgotPasswordAction(_previous: AccountFormState, form: FormData): Promise<AccountFormState> {
  const email = String(form.get("email") ?? "").trim();
  const values = { email };
  const parsed = forgotSchema.safeParse({ email });
  if (!parsed.success) return { error: "email_invalid", values };

  const address = await clientAddress();
  if (!rateLimit(`customer-forgot:${address}`, 5, 15 * 60 * 1000).ok) return { error: "rate_limited", values };

  const { settings } = await getStorefrontFresh();
  const api = customerApiFor(settings);
  if (!api || !emailReady(settings)) return { error: "unavailable", values };

  // At most three emails an hour to one address, whoever asks.
  if (!rateLimit(`customer-forgot-email:${parsed.data.email.toLowerCase()}`, 3, 60 * 60 * 1000).ok) {
    return { sent: true, values };
  }

  try {
    const token = await api.passwordResetToken(parsed.data.email);
    if (token) {
      const origin = await siteOrigin(settings);
      const link = `${origin}/account/reset?token=${encodeURIComponent(token.tokenHash)}`;
      const result = await sendPasswordReset(settings, { to: token.email, name: token.name, link, origin });
      if (!result.ok) return { error: "unavailable", values };
    }
  } catch (error) {
    console.error("[accounts] password reset failed:", error);
    return { error: "unavailable", values };
  }
  return { sent: true, values };
}

const resetSchema = z.object({
  token: z.string().min(10, "expired").max(200, "expired"),
  password: z.string().min(MIN_CUSTOMER_PASSWORD, "password_short").max(200, "password_short"),
  confirm: z.string().max(200),
});

export async function resetPasswordAction(_previous: AccountFormState, form: FormData): Promise<AccountFormState> {
  const parsed = resetSchema.safeParse({
    token: String(form.get("token") ?? ""),
    password: String(form.get("password") ?? ""),
    confirm: String(form.get("confirm") ?? ""),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message as AccountErrorCode };
  if (parsed.data.password !== parsed.data.confirm) return { error: "password_mismatch" };

  if (!rateLimit(`customer-reset:${await clientAddress()}`, 10, 15 * 60 * 1000).ok) return { error: "rate_limited" };

  const { settings } = await getStorefrontFresh();
  const api = customerApiFor(settings);
  if (!api) return { error: "unavailable" };

  let result;
  try {
    result = await api.resetPassword(parsed.data.token, parsed.data.password);
  } catch (error) {
    console.error("[accounts] password reset failed:", error);
    return { error: "unavailable" };
  }
  if (!result.ok) return { error: result.reason };
  redirect("/account?reset=1");
}
