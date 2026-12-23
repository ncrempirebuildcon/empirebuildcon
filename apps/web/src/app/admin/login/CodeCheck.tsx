"use client";
/**
 * Sign-in step 2 (board NoirCmsLogin; D-063): the 6-digit code the API emailed to the account,
 * "Send a new code" (after a minute, at most 3 times), and Back to the password step.
 *
 * SECURITY (SECURITY.md §1, D-027): the API counts every wrong code on the same lockout as
 * passwords and ends the sign-in after 5 wrong codes; a 429 shows its text. A sign-in that is
 * over (timed out after 10 minutes, too many wrong codes, no more resends) sends the person back
 * to the password step with the API's sentence. The code is cleared after every attempt and
 * never kept.
 */
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, OneTimeCodeField } from "@empire/ui";
import type { CodeOutcome } from "@/lib/auth/signInCode";

export function CodeCheck({
  email,
  resendAfterSeconds,
  verify,
  resend,
  onBack,
}: {
  email: string;
  resendAfterSeconds: number;
  verify: (code: string) => Promise<CodeOutcome>;
  resend: () => Promise<CodeOutcome & { resendAfterSeconds?: number }>;
  onBack: (message?: string) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, setWait] = useState(resendAfterSeconds);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (code.length !== 6) return setFieldError("Enter the 6 digits from the email.");
    setFieldError(undefined);
    setBusy(true);
    const outcome = await verify(code);
    setBusy(false);
    setCode("");
    if (outcome.result === "ok") return;
    if (outcome.result === "expired") return onBack(outcome.message);
    if (outcome.result === "wrong") {
      return setFieldError(outcome.message ?? "That code isn't right. Check the latest email.");
    }
    setError(outcome.message ?? "We couldn't reach the server. Please try again.");
  }

  async function onResend() {
    if (busy || wait > 0) return;
    setError(null);
    setNotice(null);
    setFieldError(undefined);
    setBusy(true);
    const outcome = await resend();
    setBusy(false);
    if (outcome.result === "ok") {
      setCode("");
      setWait(outcome.resendAfterSeconds ?? 60);
      return setNotice("A new code is on its way. Only the newest code works.");
    }
    if (outcome.result === "expired") return onBack(outcome.message);
    setError(outcome.message ?? "We couldn't reach the server. Please try again.");
  }

  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice && !error ? <Alert tone="success">{notice}</Alert> : null}
      <p className="text-cms-body">
        We emailed a 6-digit code to{" "}
        <strong className="[overflow-wrap:anywhere] text-ivory">{email}</strong>. It works once, for
        10 minutes.
      </p>
      <OneTimeCodeField
        label="6-digit code"
        value={code}
        onValueChange={setCode}
        error={fieldError}
        hint="The code is also in the email's subject line."
      />
      <Button type="submit" loading={busy} className="w-full">
        Verify and continue
      </Button>
      <Button
        variant="tertiary"
        onClick={onResend}
        disabled={busy || wait > 0}
        className="min-h-11 self-center"
      >
        {wait > 0 ? `Send a new code in ${wait} s` : "Send a new code"}
      </Button>
      <Button variant="secondary" onClick={() => onBack()} disabled={busy} className="w-full">
        Back
      </Button>
      <div className="flex gap-2.5 rounded-tile border-l-3 border-gold-500 bg-noir-700 px-3.5 py-3 text-caption">
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          className="mt-0.5 shrink-0 text-gold-400"
        >
          <path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6l7-3z" />
        </svg>
        <span>
          No email after a minute? Look in Spam, then send a new code. If you didn&apos;t try to
          sign in, change your password: someone else knows it.
        </span>
      </div>
    </form>
  );
}
