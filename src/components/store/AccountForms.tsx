"use client";

import Link from "next/link";
import { startTransition, useActionState, useId, type FormEvent, type InputHTMLAttributes } from "react";
import { buttonClass } from "@/components/ui/button";
import {
  customerSignInAction,
  customerSignUpAction,
  forgotPasswordAction,
  resetPasswordAction,
  type AccountFormState,
} from "@/server/actions/account";
import { useStore } from "./StoreProvider";

/**
 * Shopper sign-up and log-in. Like the dashboard's sign-in, a failed attempt
 * keeps what was typed (except passwords), and the plain form action still
 * works without JavaScript.
 */

function useAccountForm(action: (previous: AccountFormState, form: FormData) => Promise<AccountFormState>) {
  const [state, dispatch, pending] = useActionState(action, {});
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => dispatch(data));
  };
  return { state, dispatch, pending, onSubmit };
}

export function SignUpForm({ next }: { next: string }) {
  const { t } = useStore();
  const { state, dispatch, pending, onSubmit } = useAccountForm(customerSignUpAction);

  if (state.confirmEmail) {
    return (
      <div className="rounded-card border border-line p-6" role="status">
        <h2 className="text-lg font-semibold">{t.account.confirmEmailTitle}</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">{t.account.confirmEmailText(state.values?.email ?? "")}</p>
        <Link href={`/account/login?next=${encodeURIComponent(next)}`} className={buttonClass({ variant: "dark", className: "mt-5" })}>
          {t.account.logIn}
        </Link>
      </div>
    );
  }

  return (
    <form action={dispatch} onSubmit={onSubmit} className="space-y-4" data-testid="signup-form">
      {state.error && <ErrorNotice message={t.account.errors[state.error]} />}
      <input type="hidden" name="next" value={next} />
      <AccountField label={t.account.name} name="name" autoComplete="name" defaultValue={state.values?.name} required maxLength={80} />
      <AccountField
        label={t.account.email}
        name="email"
        type="email"
        autoComplete="email"
        dir="ltr"
        defaultValue={state.values?.email}
        required
      />
      <AccountField
        label={t.account.password}
        hint={t.account.passwordHint}
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={8}
        required
      />
      <AccountField label={t.account.confirmPassword} name="confirm" type="password" autoComplete="new-password" required />
      <button type="submit" disabled={pending} className={buttonClass({ size: "lg", full: true })}>
        {pending ? t.account.signingUp : t.account.signUp}
      </button>
    </form>
  );
}

export function LogInForm({ next }: { next: string }) {
  const { t } = useStore();
  const { state, dispatch, pending, onSubmit } = useAccountForm(customerSignInAction);
  return (
    <form action={dispatch} onSubmit={onSubmit} className="space-y-4" data-testid="login-form">
      {state.error && <ErrorNotice message={t.account.errors[state.error]} />}
      <input type="hidden" name="next" value={next} />
      <AccountField
        label={t.account.email}
        name="email"
        type="email"
        autoComplete="email"
        dir="ltr"
        defaultValue={state.values?.email}
        required
      />
      <AccountField label={t.account.password} name="password" type="password" autoComplete="current-password" required />
      <button type="submit" disabled={pending} className={buttonClass({ size: "lg", full: true })}>
        {pending ? t.account.loggingIn : t.account.logIn}
      </button>
    </form>
  );
}

export function ForgotPasswordForm() {
  const { t } = useStore();
  const { state, dispatch, pending, onSubmit } = useAccountForm(forgotPasswordAction);

  if (state.sent) {
    return (
      <div className="rounded-card border border-line p-6" role="status" data-testid="forgot-sent">
        <h2 className="text-lg font-semibold">{t.account.confirmEmailTitle}</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">{t.account.forgotSent(state.values?.email ?? "")}</p>
      </div>
    );
  }

  return (
    <form action={dispatch} onSubmit={onSubmit} className="space-y-4" data-testid="forgot-form">
      {state.error && <ErrorNotice message={t.account.errors[state.error]} />}
      <AccountField
        label={t.account.email}
        name="email"
        type="email"
        autoComplete="email"
        dir="ltr"
        defaultValue={state.values?.email}
        required
      />
      <button type="submit" disabled={pending} className={buttonClass({ size: "lg", full: true })}>
        {pending ? t.account.sendingLink : t.account.sendLink}
      </button>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const { t } = useStore();
  const { state, dispatch, pending, onSubmit } = useAccountForm(resetPasswordAction);
  const linkUsed = state.error === "expired" || state.error === "weak_password";
  return (
    <form action={dispatch} onSubmit={onSubmit} className="space-y-4" data-testid="reset-form">
      {state.error && <ErrorNotice message={t.account.errors[state.error]} />}
      {linkUsed ? (
        <Link href="/account/forgot" className={buttonClass({ size: "lg", full: true })}>
          {t.account.requestNewLink}
        </Link>
      ) : (
        <>
          <input type="hidden" name="token" value={token} />
          <AccountField
            label={t.account.newPassword}
            hint={t.account.passwordHint}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
          />
          <AccountField label={t.account.confirmPassword} name="confirm" type="password" autoComplete="new-password" required />
          <button type="submit" disabled={pending} className={buttonClass({ size: "lg", full: true })}>
            {pending ? t.account.savingPassword : t.account.savePassword}
          </button>
        </>
      )}
    </form>
  );
}

function ErrorNotice({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-[var(--radius-control)] bg-warning-soft px-4 py-3 text-sm font-medium text-warning">
      {message}
    </p>
  );
}

function AccountField({
  label,
  hint,
  ...input
}: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="w-full rounded-[var(--radius-control)] border border-line-strong bg-paper px-3.5 py-3 text-[0.95rem] outline-none transition-colors placeholder:text-ink-3 focus:border-ink"
        {...input}
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-ink-3">
          {hint}
        </p>
      )}
    </div>
  );
}
