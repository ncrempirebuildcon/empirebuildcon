// Account journeys (Phase 4 part 5, D-063, SECURITY.md §1), in order, with one throwaway admin
// made in the run ("E2E Invitee …"):
//   1. The super-admin invites them from Users & roles; the setup link arrives in the API's
//      development mailbox; they choose a password on /admin/setup (the token leaves the address
//      bar) and sign in: the password, then the 6-digit code emailed to them (sign-in 1 of this
//      file). My account explains how signing in works.
//   2. They sign in again (sign-in 2): a wrong code is refused and stays on the step; "Send a new
//      code" waits a minute; the right code from the mailbox signs them in.
//   3. "Forgot password?" with an address that has no account and with theirs shows the same
//      message; the reset link from the mailbox sets a new password (no sign-in needed to prove
//      it): their open session is signed out.
// The super-admin's own session is reused (CMS_STATE). This file adds exactly 2 sign-ins and 2
// reset requests (fresh addresses each run) to a run, and no public lead submissions.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CMS_STATE,
  enterEmailedCode,
  runId,
  seriousA11yViolations,
  submitPassword,
} from "../lib/auth";
import { latestMail, linkTo, signInCode } from "../lib/mail";

test.describe.configure({ mode: "serial", timeout: 120_000 });

const run = runId();
const invitee = {
  email: `e2e-invitee-${run}@example.com`,
  name: `E2E Invitee ${run}`,
  password: `first password for ${run}`,
  newPassword: `second password for ${run}`,
};
type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;
// Shared between the steps of this file only, in memory; nothing is written to disk.
const state: { session?: StorageState } = {};

async function expectClean(page: Page, label: string) {
  await expect(page).toHaveTitle(/\S/);
  expect(await seriousA11yViolations(page), label).toEqual([]);
}

test("an invited admin sets a password from the emailed link and signs in", async ({ browser }) => {
  const admin = await browser.newContext({ storageState: CMS_STATE });
  const page = await admin.newPage();
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "+ Invite user" }).click();
  const form = page.getByRole("form", { name: "Invite a user" });
  await form.getByLabel("Work email").fill(invitee.email);
  await form.getByLabel("Name").fill(invitee.name);
  await form.getByLabel("Role").selectOption("admin");
  await form.getByRole("button", { name: "Send invite link" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: `Invite sent to ${invitee.email}` }),
  ).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: invitee.email });
  await expect(row.getByText("Invited", { exact: true })).toBeVisible();

  // The setup link arrives in the development mailbox, never in the API's answers.
  const mail = await latestMail(page.request, invitee.email, { template: "setup_link" });
  const setupLink = linkTo(mail, "/admin/setup");
  await admin.close();

  const context = await browser.newContext();
  const person = await context.newPage();
  await person.goto(setupLink);
  await expect(person).toHaveURL(/\/admin\/setup$/);
  await person.getByLabel("Choose a password", { exact: true }).fill(invitee.password);
  await person.getByRole("button", { name: "Set password" }).click();
  await expect(person).toHaveURL(/\/admin\/login\?done=setup$/);
  await expect(
    person.getByRole("status").filter({ hasText: "Your password is set." }),
  ).toBeVisible();

  // Sign-in 1: the password, then the emailed code.
  const before = await submitPassword(person, invitee.email, invitee.password);
  await expectClean(person, "sign-in code step");
  await enterEmailedCode(person, invitee.email, before);
  await expect(person).toHaveURL(/\/admin$/);
  await expect(person.getByText(`Signed in as ${invitee.name}`)).toBeVisible();

  // The same link can't be used twice.
  const reuse = await context.newPage();
  await reuse.goto(setupLink);
  await reuse.getByLabel("Choose a password", { exact: true }).fill(`another password ${run}`);
  await reuse.getByRole("button", { name: "Set password" }).click();
  await expect(reuse.getByText("This link has expired or was used already")).toBeVisible();
  await reuse.close();

  // My account says how signing in works (no authenticator app since D-063).
  await person.getByRole("link", { name: "My account" }).click();
  const signingIn = person.getByRole("region", { name: "Signing in" });
  await expect(signingIn.getByText(/a 6-digit code we email to/)).toBeVisible();
  await expect(signingIn.getByText(/signed in for 24 hours/)).toBeVisible();
  await expectClean(person, "my account");
  await context.close();
});

test("a wrong code stays on the step, and the emailed code signs in", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  // Sign-in 2: the password is right, so the code step follows (no session yet).
  await page.goto("/admin/login");
  const before = await submitPassword(page, invitee.email, invitee.password);
  expect((await context.cookies()).some((c) => c.name === "__Host-empire_session")).toBe(false);
  await expect(page.getByText(invitee.email)).toBeVisible();
  const mail = await latestMail(page.request, invitee.email, {
    template: "sign_in_code",
    after: before,
  });
  const code = signInCode(mail);
  await page.getByLabel("6-digit code").fill(code === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page.getByText("That code isn't right. Check the latest email")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
  const resend = page.getByRole("button", { name: /^Send a new code/ });
  await expect(resend).toHaveAttribute("aria-disabled", "true");
  await page.getByLabel("6-digit code").fill(code);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByText(`Signed in as ${invitee.name}`)).toBeVisible();

  // Kept for the reset journey: a password reset must sign this session out.
  state.session = await context.storageState();
  await context.close();
});

test("forgot password: the same message for any address, and the link signs old sessions out", async ({
  browser,
  page,
}) => {
  const unknown = `e2e-nobody-${run}@example.com`;
  await page.goto("/admin/forgot");
  await page.getByLabel("Work email").fill(unknown);
  await page.getByRole("button", { name: "Send reset link" }).click();
  const message = page.getByRole("status").filter({ hasText: "Check your email" });
  await expect(message).toBeVisible();
  const forUnknown = await message.textContent();

  await page.goto("/admin/forgot");
  await page.getByLabel("Work email").fill(invitee.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(message).toBeVisible();
  expect(await message.textContent()).toBe(forUnknown);

  const mail = await latestMail(page.request, invitee.email, { template: "reset_link" });
  const resetLink = linkTo(mail, "/admin/reset");
  await page.goto(resetLink);
  await expect(page).toHaveURL(/\/admin\/reset$/);
  const response = page.waitForResponse("**/api/v1/auth/password/reset");
  await page.getByLabel("New password", { exact: true }).fill(invitee.newPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  expect((await response).status()).toBe(204);
  await expect(page).toHaveURL(/\/admin\/login\?done=reset$/);

  // The session from the sign-in journey was signed out by the reset.
  const old = await browser.newContext({ storageState: state.session });
  const me = await old.request.get("/api/v1/auth/me");
  expect(me.status()).toBe(401);
  await old.close();
});
