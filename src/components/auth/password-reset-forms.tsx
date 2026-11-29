"use client";

import { ArrowLeft, ArrowRight, KeyRound, MailCheck } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { forgotPasswordAction, resetPasswordAction } from "@/app/actions/auth";
import { GoogleButton, PasswordInput, SubmitButton } from "@/components/auth/auth-forms";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { InlineError } from "@/components/ui/states";

const RESET_LINK_EXPIRED = "reset_link_expired";

function BackToSignIn() {
  return (
    <p className="mt-8 text-center text-sm text-muted">
      <Link href="/login" className="inline-flex items-center gap-1.5 font-medium text-fg underline-offset-4 hover:underline">
        <ArrowLeft className="size-3.5" /> Back to sign in
      </Link>
    </p>
  );
}

function IconTile({ children }: { children: React.ReactNode }) {
  return <div className="grid size-12 place-items-center rounded-xl border border-line-strong bg-surface-2">{children}</div>;
}

export function ForgotPasswordForm({ email, google, expired }: { email?: string; google: boolean; expired?: boolean }) {
  const [state, action] = useActionState(forgotPasswordAction, null);
  const result = state?.ok ? state.data : null;

  if (result?.status === "sent") {
    return (
      <div>
        <IconTile>
          <MailCheck className="size-5 text-accent" />
        </IconTile>
        <h1 className="headline mt-6 text-[36px]">Check your inbox</h1>
        <p className="mt-3 text-[15px] text-muted">
          If <span className="text-fg">{result.email}</span> has a Skylark password, we&apos;ve sent it a link to choose a new one. The link works once and expires in an hour.
        </p>
        <p className="mt-4 text-[13px] text-subtle">Nothing after a few minutes? Check your spam folder, or try again below.</p>
        <form action={action} className="mt-6">
          <input type="hidden" name="email" value={result.email} />
          <SubmitButton>Send the link again</SubmitButton>
        </form>
        <BackToSignIn />
      </div>
    );
  }

  const fieldError = state && !state.ok ? state.fieldErrors?.email?.[0] : undefined;
  const typed = state?.values?.email ?? email;

  return (
    <div>
      <h1 className="headline text-[40px]">Forgot your password?</h1>
      <p className="mt-3 text-[15px] text-muted">Enter the email you sign in with and we&apos;ll send you a link to choose a new password.</p>

      <div className="mt-8 space-y-4">
        {expired && !state && <InlineError title="That reset link has expired" message="Links work once and expire after an hour. Ask for a new one below." />}

        {result?.status === "use_google" && (
          <div role="status" className="rounded-lg border border-line bg-surface px-4 py-3 text-[13px] text-muted">
            <p className="font-medium text-fg">This account uses Google sign-in</p>
            <p className="mt-0.5">
              <span className="text-fg">{result.email}</span> signs in with Google, so there&apos;s no Skylark password to reset.
              {google ? " Continue with Google below." : " Google sign-in is unavailable right now, so please try again later."} To change your Google password, use your Google account settings.
            </p>
            {google && (
              <div className="mt-3">
                <GoogleButton next="/dashboard" loginHint={result.email} />
              </div>
            )}
          </div>
        )}

        {result?.status === "no_account" && (
          <div role="status" className="rounded-lg border border-line bg-surface px-4 py-3 text-[13px] text-muted">
            <p className="font-medium text-fg">No account uses that email</p>
            <p className="mt-0.5">
              Check for a typo, or{" "}
              <Link href={`/signup?${new URLSearchParams({ email: result.email, from: "login" })}`} className="font-medium text-fg underline-offset-4 hover:underline">
                create an account
              </Link>{" "}
              with <span className="text-fg">{result.email}</span>.
            </p>
          </div>
        )}

        <form action={action} className="space-y-4" noValidate>
          {state && !state.ok && !state.fieldErrors && <InlineError title="Couldn't send the link" message={state.error} />}
          <Field label="Email" htmlFor="email" error={fieldError}>
            <Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={typed} key={typed} aria-invalid={!!fieldError || undefined} className="h-10" />
          </Field>
          <SubmitButton>
            Send reset link <ArrowRight />
          </SubmitButton>
        </form>
      </div>

      <BackToSignIn />
    </div>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action] = useActionState(resetPasswordAction, null);
  const linkExpired = state && !state.ok && state.reason === RESET_LINK_EXPIRED;
  const fieldError = state && !state.ok ? (state.fieldErrors?.password?.[0] ?? state.fieldErrors?.token?.[0]) : undefined;

  if (!token || linkExpired) {
    return (
      <div>
        <IconTile>
          <KeyRound className="size-5 text-accent" />
        </IconTile>
        <h1 className="headline mt-6 text-[36px]">{token ? "This link has expired" : "This link isn't complete"}</h1>
        <p className="mt-3 text-[15px] text-muted">
          {token
            ? "Reset links work once and expire after an hour. Ask for a new one and use the newest email."
            : "Open the link from your reset email again, or copy the whole address into your browser."}
        </p>
        <Button asChild size="lg" className="mt-6 w-full">
          <Link href={token ? "/forgot-password?expired=1" : "/forgot-password"}>
            Get a new link <ArrowRight />
          </Link>
        </Button>
        <BackToSignIn />
      </div>
    );
  }

  return (
    <div>
      <h1 className="headline text-[40px]">Choose a new password</h1>
      <p className="mt-3 text-[15px] text-muted">You&apos;ll be signed in once it&apos;s saved, and signed out everywhere else.</p>
      <form action={action} className="mt-8 space-y-4" noValidate>
        <input type="hidden" name="token" value={token} />
        {state && !state.ok && !state.fieldErrors && <InlineError title="Couldn't save your password" message={state.error} />}
        <Field label="New password" htmlFor="password" hint="At least 10 characters, with a letter and a number." error={fieldError}>
          <PasswordInput id="password" autoComplete="new-password" invalid={!!fieldError} />
        </Field>
        <SubmitButton>
          Save and sign in <ArrowRight />
        </SubmitButton>
      </form>
      <BackToSignIn />
    </div>
  );
}
