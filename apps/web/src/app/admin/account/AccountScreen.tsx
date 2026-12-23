"use client";
/**
 * My account: who you are signed in as, your password, and how signing in works (D-063: a code
 * emailed at every sign-in, 24-hour sessions). One unsaved-changes guard for the screen
 * (useUnsavedChanges explains why).
 */
import { useCallback } from "react";
import { ROLE_LABELS } from "@/lib/labels";
import { Panel } from "@/components/admin/states";
import { useDirtyParts, useUnsavedChanges } from "@/components/admin/useUnsavedChanges";
import { useAdminSession } from "../session-context";
import { ChangePassword } from "./ChangePassword";

export function AccountScreen() {
  const { me } = useAdminSession();
  const parts = useDirtyParts();
  const { report } = parts;
  const onPasswordDirty = useCallback((dirty: boolean) => report("password", dirty), [report]);
  const { dialog } = useUnsavedChanges(parts.dirty);

  return (
    <>
      <Panel
        id="me"
        title="Your account"
        description="Ask the super-admin to change your name, email or role."
      >
        <dl className="grid gap-x-6 gap-y-2 text-small sm:grid-cols-[auto_1fr]">
          <dt className="text-muted">Name</dt>
          <dd className="font-semibold text-ivory">{me.name}</dd>
          <dt className="text-muted">Work email</dt>
          <dd className="[overflow-wrap:anywhere] text-ivory">{me.email}</dd>
          <dt className="text-muted">Role</dt>
          <dd className="text-ivory">{ROLE_LABELS[me.role] ?? me.role}</dd>
        </dl>
      </Panel>
      <ChangePassword onDirtyChange={onPasswordDirty} />
      <Panel id="sign-in" title="Signing in" description="How the CMS keeps your account safe.">
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-small">
          <li>
            Every sign-in needs your password and a 6-digit code we email to{" "}
            <strong className="[overflow-wrap:anywhere] text-ivory">{me.email}</strong>.
          </li>
          <li>You stay signed in for 24 hours, then sign in again with a new code.</li>
          <li>
            On the live site your account works on one device at a time: signing in somewhere new
            signs the other device out.
          </li>
          <li>Got a code you didn&apos;t ask for? Someone knows your password: change it above.</li>
        </ul>
      </Panel>
      {dialog}
    </>
  );
}
