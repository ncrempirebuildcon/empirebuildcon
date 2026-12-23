/**
 * Staff sign-in page (design canvas board "NoirCmsLogin"): email and password, then the code
 * emailed to the account (D-063; LoginForm.tsx draws the card, because each step has its own
 * heading).
 *
 * `?done=setup|reset` shows a confirmation after a setup or reset link was used, and
 * `?done=elsewhere` says the last session ended because the account signed in on another device.
 * It carries no secret; unknown values are ignored.
 */
import type { Metadata } from "next";
import { doneKind } from "@/lib/auth/links";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = { title: "Staff sign-in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <LoginForm done={doneKind((await searchParams).done)} />;
}
