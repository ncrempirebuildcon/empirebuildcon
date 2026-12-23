/**
 * Server-side session check for CMS pages. Import only from Server Components.
 *
 * How it works:
 *   1. Read the session cookie from the incoming request (it is HttpOnly, so only the server sees it).
 *   2. Call the API's /api/v1/auth/me directly at API_ORIGIN with that cookie and a 3-second timeout
 *      (ARCHITECTURE.md §3: the API may be slow to wake on free hosting).
 *   3. 401 means signed out (return null); any other failure is thrown so error.tsx shows "Try again".
 *      A 401 that says the account signed in on another device (D-063) sends the person to the
 *      sign-in page with that reason.
 *
 * SECURITY: only the session cookie is forwarded, never the visitor's other cookies; the edge
 * headers (lib/edge.ts) are added so the API accepts the call.
 */
import { cookies, headers as requestHeaders } from "next/headers";
import { redirect } from "next/navigation";
import { createApiClient, unwrap } from "@empire/api-client";
import type { SessionUser } from "./api";
import { signedInElsewhere } from "./auth/signInCode";
import { edgeHeaders } from "./edge";
import { SIGN_IN_PATH, SIGNED_OUT_ELSEWHERE_PATH } from "./routes";

// DO NOT CHANGE: the cookie name is fixed by the API (SECURITY.md §1); the __Host- prefix makes
// browsers refuse it unless it is Secure, host-only and Path=/.
export const SESSION_COOKIE = "__Host-empire_session";

type SessionCheck = { user: SessionUser } | { user: null; elsewhere: boolean };

async function checkSession(): Promise<SessionCheck> {
  const session = (await cookies()).get(SESSION_COOKIE);
  if (!session) return { user: null, elsewhere: false };

  const incoming = await requestHeaders();
  const api = createApiClient({
    baseUrl: process.env.API_ORIGIN ?? "http://localhost:8000",
    // SECURITY: the edge headers prove this call comes from our server (proxy.ts explains why).
    headers: {
      cookie: `${SESSION_COOKIE}=${session.value}`,
      ...edgeHeaders((n) => incoming.get(n)),
    },
    timeoutMs: 3000,
  });
  const result = await api.GET("/api/v1/auth/me");
  if (result.response.status === 401) {
    return { user: null, elsewhere: signedInElsewhere(result.error) };
  }
  return { user: unwrap(result) };
}

export async function getSessionUser(): Promise<SessionUser | null> {
  return (await checkSession()).user;
}

/**
 * The signed-in staff member for a CMS page, or a redirect to the sign-in page.
 * WHY in every page and not only a layout: layouts are not re-rendered on client navigation,
 * so a check there would not run again when the session ends (Next.js "partial rendering").
 */
export async function requireSessionUser(): Promise<SessionUser> {
  const check = await checkSession();
  if (check.user) return check.user;
  redirect(check.elsewhere ? SIGNED_OUT_ELSEWHERE_PATH : SIGN_IN_PATH);
}
