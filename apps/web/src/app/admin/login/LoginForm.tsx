"use client";
/**
 * Sign-in (board NoirCmsLogin), in two steps (D-063):
 *   1. Email + password → POST /api/v1/auth/login. 202: the password was right and a 6-digit
 *      code is on its way to the account's email (no session yet; the API set a 10-minute
 *      HttpOnly `__Host-empire_2fa` cookie).
 *   2. The code → POST /api/v1/auth/code, which starts the session (24 hours), or "Send a new
 *      code" → POST /api/v1/auth/code/resend. "Back", or a sign-in that is over, returns to the
 *      password form.
 *
 * `?done=elsewhere` (lib/auth/links.ts) says the last session ended because the account signed
 * in on another device (production allows one at a time).
 *
 * SECURITY (handbook/SECURITY.md §1):
 * - Wrong email and wrong password show the SAME message, so the form never reveals which
 *   accounts exist. Keep it that way.
 * - After 5 failures (passwords and codes together) the API locks the account for 15 minutes on
 *   that network and answers 429; we show its text.
 * - Nothing is stored in localStorage/sessionStorage; the session is an HttpOnly cookie. The code
 *   lives only in component memory and is never logged.
 */
import Link from "next/link";
import { useCallback, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, PasswordField, TextField } from "@empire/ui";
import { ProblemError, unwrap } from "@empire/api-client";
import { api, type Schema } from "@/lib/api";
import { DONE_MESSAGES, DONE_TONES, type DoneKind } from "@/lib/auth/links";
import { codeOutcome, type CodeOutcome } from "@/lib/auth/signInCode";
import { FORGOT_PATH } from "@/lib/routes";
import { AuthCard } from "@/components/admin/auth/AuthCard";
import { CodeCheck } from "./CodeCheck";

const WRONG_CREDENTIALS = "Email or password is incorrect.";
const LOCKED = "Too many attempts. Try again in 15 minutes.";
const UNREACHABLE = "We couldn't reach the server. Please try again.";
const HOME = "/admin";

type CodeSent = Schema<"SignInCodeSent">;
type Step = { name: "password" } | { name: "code"; sent: CodeSent };

export function LoginForm({ done }: { done: DoneKind | null }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ name: "password" });
  const [notice, setNotice] = useState<string | null>(null);

  const back = useCallback((message?: string) => {
    setStep({ name: "password" });
    setNotice(message ?? null);
  }, []);

  const verify = useCallback(
    async (code: string): Promise<CodeOutcome> => {
      try {
        unwrap(await api.POST("/api/v1/auth/code", { body: { code } }));
        router.replace(HOME);
        return { result: "ok" };
      } catch (err) {
        return codeOutcome(err);
      }
    },
    [router],
  );

  const resend = useCallback(async () => {
    try {
      const sent = unwrap(await api.POST("/api/v1/auth/code/resend"));
      return { result: "ok" as const, resendAfterSeconds: sent.resend_after_seconds };
    } catch (err) {
      return codeOutcome(err);
    }
  }, []);

  if (step.name === "code") {
    return (
      <AuthCard eyebrow="STEP 2 OF 2" title="Check your email">
        <CodeCheck
          email={step.sent.email}
          resendAfterSeconds={step.sent.resend_after_seconds}
          verify={verify}
          resend={resend}
          onBack={back}
        />
      </AuthCard>
    );
  }
  return (
    <AuthCard eyebrow="EMPIRE CMS" title="Staff sign-in">
      <PasswordStep
        done={done}
        notice={notice}
        onCodeSent={(sent) => {
          setNotice(null);
          setStep({ name: "code", sent });
        }}
      />
    </AuthCard>
  );
}

function PasswordStep({
  done,
  notice,
  onCodeSent,
}: {
  done: DoneKind | null;
  notice: string | null;
  onCodeSent: (sent: CodeSent) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; detail?: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setFieldErrors({});
    if (!email.trim() || !password) {
      setFieldErrors({
        email: email.trim() ? undefined : "Enter your email address.",
        password: password ? undefined : "Enter your password.",
      });
      return;
    }
    setBusy(true);
    try {
      const result = await api.POST("/api/v1/auth/login", {
        body: { email: email.trim(), password },
      });
      const sent = unwrap(result);
      setPassword("");
      setBusy(false);
      onCodeSent(sent);
    } catch (err) {
      setBusy(false);
      if (err instanceof ProblemError) {
        if (err.status === 401) {
          return setError({
            title: WRONG_CREDENTIALS,
            detail:
              "Check both and try again. After 5 failed tries the account locks for 15 minutes.",
          });
        }
        if (err.status === 429) {
          return setError({
            title: err.problem.detail ?? LOCKED,
            detail: "If you need access sooner, ask the super-admin to unlock your account.",
          });
        }
        if (err.status === 422) {
          return setFieldErrors({
            email: err.fieldError("email") ? "Enter a valid email address." : undefined,
            password: err.fieldError("password") ? "Enter your password." : undefined,
          });
        }
      }
      setError({ title: UNREACHABLE });
    }
  }

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      className="flex flex-col gap-5"
      aria-describedby={error ? "login-error" : undefined}
    >
      {done && !error && !notice ? (
        <Alert tone={DONE_TONES[done]}>{DONE_MESSAGES[done]}</Alert>
      ) : null}
      {notice && !error ? <Alert tone="info">{notice}</Alert> : null}
      {error ? (
        <div id="login-error">
          <Alert tone="error" title={error.title}>
            {error.detail ?? null}
          </Alert>
        </div>
      ) : null}
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="username"
        inputMode="email"
        placeholder="name@empirebuildcon.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={fieldErrors.email}
      />
      <PasswordField
        label="Password"
        name="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={fieldErrors.password}
      />
      <div className="flex justify-end">
        <Link href={FORGOT_PATH} className="inline-flex min-h-11 items-center text-small font-bold">
          Forgot password?
        </Link>
      </div>
      <Button type="submit" loading={busy} className="w-full">
        Sign in
      </Button>
      <p className="text-caption text-muted">
        After your password we email you a 6-digit code. You stay signed in for 24 hours. Password
        reset links work once and expire after 30 minutes.
      </p>
    </form>
  );
}
