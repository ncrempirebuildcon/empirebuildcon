"use client";
/**
 * The home page's opening curtain (D-067, DESIGN_SYSTEM §10): the brand mark and a gold line on
 * black for about a second, then it lifts off the page.
 *
 * Collaborators: app/(site)/motion.css (the whole animation; this file only decides whether the
 * element exists), MotionRoot.tsx (says when the site has been opened).
 *
 * INVARIANT: the curtain is decoration. It is hidden from assistive technology, never takes a
 * click, and is visible only while its CSS animation runs (motion.css), so it can't be left
 * covering the page. With reduced motion it isn't displayed at all.
 */
import Image from "next/image";
import { useState } from "react";

/** True once the site's shell has been on screen, on any page. Browser only; never on the server. */
let siteOpened = false;

/** MotionRoot calls this when the shell first shows, so a later visit to home skips the curtain. */
export function markSiteOpened(): void {
  siteOpened = true;
}

export function IntroCurtain() {
  // WHY once, and only when home is the page the visitor arrives on: coming back to home from
  // another page of the site is a step inside the visit, and a curtain there would be a delay.
  // The server always renders it (the flag is set in the browser only), so the first paint of a
  // fresh visit has it and hydration matches.
  const [show] = useState(() => !siteOpened);
  if (!show) return null;
  return (
    <div className="mo-curtain" aria-hidden="true" data-testid="intro-curtain">
      <div className="mo-curtain-inner">
        <Image
          src="/brand/logo-mark-noir.webp"
          alt=""
          width={96}
          height={96}
          unoptimized
          className="h-20 w-auto"
        />
        <span className="mo-curtain-line" />
      </div>
    </div>
  );
}

export default IntroCurtain;
