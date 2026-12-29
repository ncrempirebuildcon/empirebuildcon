/**
 * Helpers for CMS journeys: sign in as the throwaway super-admin (or the sales user) from
 * global-setup.ts (password, then the code from the API's development mailbox, D-063), call the API as that user (with the session cookie and CSRF token, exactly like
 * the CMS does), upload a file the same way, and run axe.
 *
 * CMS specs reuse signed-in sessions (`CMS_STATE` for the super-admin, `SALES_STATE` for the sales
 * user, both saved by specs/auth.setup.ts) because the API allows only 10 sign-in attempts per
 * network per 15 minutes (SECURITY.md §1).
 *
 * SECURITY: the credentials and the saved session exist only for this test run (qa/.auth is
 * git-ignored); the CSRF token is read from /auth/me like the browser app does, never stored.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type APIResponse, type Page } from "@playwright/test";
import { AUTH_FILE, SALES_AUTH_FILE } from "../global-setup";
import { latestMail, newestMailId, signInCode } from "./mail";

/** Saved browser state (session cookie) of the signed-in throwaway super-admin. */
export const CMS_STATE = resolve(dirname(AUTH_FILE), "cms-state.json");
/** Saved browser state of the signed-in throwaway sales user (sees only their own leads). */
export const SALES_STATE = resolve(dirname(AUTH_FILE), "sales-state.json");

export interface E2EUser {
  email: string;
  password: string;
  name: string;
}

export function e2eUser(): E2EUser {
  return JSON.parse(readFileSync(AUTH_FILE, "utf8")) as E2EUser;
}

/** The throwaway sales user's credentials. */
export function salesUser(): E2EUser {
  return JSON.parse(readFileSync(SALES_AUTH_FILE, "utf8")) as E2EUser;
}

/**
 * The password step of the real form: fills it in and waits for "Check your email" (D-063).
 * Returns the id of the newest sign-in code email to `email` from BEFORE this sign-in, so the
 * caller can wait for the new one (`enterEmailedCode`).
 */
export async function submitPassword(
  page: Page,
  email: string,
  password: string,
): Promise<string | undefined> {
  const before = await newestMailId(page.request, email, "sign_in_code");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
  return before;
}

/** Step 2: reads the new code from the development mailbox and enters it, like a person would. */
export async function enterEmailedCode(
  page: Page,
  email: string,
  before: string | undefined,
): Promise<void> {
  const mail = await latestMail(page.request, email, { template: "sign_in_code", after: before });
  await page.getByLabel("6-digit code").fill(signInCode(mail));
  await page.getByRole("button", { name: "Verify and continue" }).click();
}

/** Signs in through the real form (the super-admin by default) and waits for the dashboard. */
export async function signIn(page: Page, user: E2EUser = e2eUser()): Promise<void> {
  await page.goto("/admin/login");
  const before = await submitPassword(page, user.email, user.password);
  await enterEmailedCode(page, user.email, before);
  await expect(page).toHaveURL(/\/admin$/);
}

/** A unique suffix so repeated runs against the same database never clash on names or slugs. */
export function runId(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Calls the API through the website as the signed-in user (cookie + X-CSRF-Token). */
export async function apiCall(
  page: Page,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  data?: unknown,
): Promise<APIResponse> {
  const me = await page.request.get("/api/v1/auth/me");
  expect(me.status()).toBe(200);
  const { csrf_token: csrf } = (await me.json()) as { csrf_token: string };
  return page.request.fetch(path, {
    method,
    data,
    headers: { "X-CSRF-Token": csrf },
  });
}

/**
 * Uploads a file through a multipart API endpoint as the signed-in user (e.g. a photo to
 * POST /api/v1/admin/media/images), for setting up a screen without clicking through it.
 */
export async function apiUpload(
  page: Page,
  path: string,
  fields: Record<string, string | { name: string; mimeType: string; buffer: Buffer }>,
): Promise<APIResponse> {
  const me = await page.request.get("/api/v1/auth/me");
  expect(me.status()).toBe(200);
  const { csrf_token: csrf } = (await me.json()) as { csrf_token: string };
  return page.request.post(path, { multipart: fields, headers: { "X-CSRF-Token": csrf } });
}

/**
 * Waits for running colour fades and slide-ins to end.
 *
 * WHY: axe measures the colours of one moment. Halfway through a pill's 150 ms fade, gold text on
 * gold fails the contrast rule although both the start and the end pass, so the result depended
 * on how fast the machine was. Endless animations (spinners) are skipped.
 */
async function animationsEnded(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== "running" || a.effect?.getComputedTiming().endTime === Infinity,
      ),
  );
}

/** axe (WCAG 2.1 A/AA): the serious and critical violations on the page, as "id: help" lines. */
export async function seriousA11yViolations(page: Page): Promise<string[]> {
  await animationsEnded(page);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
}
