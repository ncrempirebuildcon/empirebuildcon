/**
 * What an answer to the sign-in code step means (POST /auth/code and /auth/code/resend, D-063,
 * SECURITY.md §1): signed in or sent, a wrong code (try again), a sign-in that is over (back to
 * the password form), a wait (429: the lockout, the code cap, or "a new code in a minute"), or
 * no answer at all.
 *
 * WHY the sentences: the API answers 401 for a wrong code, for a sign-in that timed out (no,
 * expired or used cookie) and after 5 wrong codes; only its `detail` tells them apart.
 */
import { ProblemError } from "@empire/api-client";

export interface CodeOutcome {
  result: "ok" | "wrong" | "expired" | "wait" | "offline";
  message?: string;
}

const LOCKED = "Too many attempts. Try again in 15 minutes.";
const OVER = /^(Your sign-in timed out|Too many wrong codes|No more codes for this sign-in)/;

export function codeOutcome(error: unknown): CodeOutcome {
  if (!(error instanceof ProblemError)) return { result: "offline" };
  const detail = error.problem.detail ?? undefined;
  if (detail && OVER.test(detail)) return { result: "expired", message: detail };
  if (error.status === 429) return { result: "wait", message: detail ?? LOCKED };
  if (error.status === 401 || error.status === 422) return { result: "wrong", message: detail };
  return { result: "offline", message: detail };
}

/** The problem type the API gives a session ended by a sign-in on another device (D-063). */
export const SIGNED_IN_ELSEWHERE = "/problems/signed-in-elsewhere";

/** True when a 401 says the session ended because the account signed in on another device. */
export function signedInElsewhere(problem: unknown): boolean {
  return (
    typeof problem === "object" &&
    problem !== null &&
    (problem as { type?: unknown }).type === SIGNED_IN_ELSEWHERE
  );
}
