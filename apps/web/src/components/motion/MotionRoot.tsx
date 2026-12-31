"use client";
/**
 * Scroll-driven motion for the public site (D-067, DESIGN_SYSTEM §10): content below the screen
 * rises into place as it arrives, and the header shows how far down the page the visitor is.
 * Renders nothing; it only sets attributes that app/(site)/motion.css styles.
 *
 * What it looks for (set by the server-rendered components):
 *   - `[data-mo-blocks] > *`   each block of a page-builder page;
 *   - `[data-mo-stagger] > *`  the items of a grid, one after another along each row;
 *   - `[data-mo-reveal]`       any other single element.
 *
 * INVARIANT (fail-safe): an element is moved off its place only by this file, only when it is
 * below the screen at that moment, and this file then watches exactly that element. Content
 * that arrives later, or that this file never sees, stays where the page put it. Nothing is
 * ever hidden, with or without motion.
 *
 * Off entirely with `prefers-reduced-motion: reduce` (also when the setting changes while the
 * page is open) and where the browser has no IntersectionObserver.
 */
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { markSiteOpened } from "./IntroCurtain";

const TARGETS = "[data-mo-blocks] > *, [data-mo-stagger] > *, [data-mo-reveal]";
const REDUCED = "(prefers-reduced-motion: reduce)";
/** An element counts as on screen when its top is above this share of the window's height. */
const ON_SCREEN = 0.94;
/** Longest stagger step that still feels like one movement. */
const MAX_STEP = 5;
/** The reveal's length in motion.css (900 ms, the hairline 1100 ms + 120 ms) with a margin. */
const REVEAL_MS = 1400;
const STEP_MS = 85;

function subscribeReduced(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The item's place in its row, so each row of a grid starts its stagger again. */
function stepInRow(el: HTMLElement, top: number): number {
  let step = 0;
  for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) {
    if (Math.abs(prev.getBoundingClientRect().top - top) > 2) break;
    step += 1;
  }
  return Math.min(step, MAX_STEP);
}

function startMotion(): () => void {
  const root = document.documentElement;
  const header = document.querySelector<HTMLElement>("[data-site-header]");
  const pending = new Set<HTMLElement>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const clear = (el: HTMLElement) => {
    el.removeAttribute("data-mo");
    el.style.removeProperty("--mo-i");
  };

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) reveal(entry.target as HTMLElement, true);
      }
    },
    { rootMargin: "0px 0px -6% 0px" },
  );

  /** Lets the element go to its place; `animate` false puts it there at once. */
  function reveal(el: HTMLElement, animate: boolean): void {
    if (!pending.delete(el)) return;
    observer.unobserve(el);
    if (!animate) {
      clear(el);
      return;
    }
    el.setAttribute("data-mo", "in");
    const step = Number(el.style.getPropertyValue("--mo-i")) || 0;
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        clear(el);
      },
      REVEAL_MS + step * STEP_MS,
    );
    timers.add(timer);
  }

  const limit = window.innerHeight * ON_SCREEN;
  for (const el of document.querySelectorAll<HTMLElement>(TARGETS)) {
    const top = el.getBoundingClientRect().top;
    // Already on screen (or above it): it stays as the page drew it.
    if (top < limit) continue;
    if (el.parentElement?.hasAttribute("data-mo-stagger")) {
      el.style.setProperty("--mo-i", String(stepInRow(el, top)));
    }
    el.setAttribute("data-mo", "pending");
    pending.add(el);
    observer.observe(el);
  }

  let frame = 0;
  const onFrame = () => {
    frame = 0;
    const scrollTop = window.scrollY;
    const range = root.scrollHeight - window.innerHeight;
    if (header) {
      header.style.setProperty("--mo-progress", range > 0 ? (scrollTop / range).toFixed(4) : "0");
      header.toggleAttribute("data-scrolled", scrollTop > 24);
    }
    // WHY: a jump (a #link, the End key) can carry the visitor past an element without it ever
    // crossing the screen, and the observer then says nothing. Such an element is put in place
    // without a movement nobody would see.
    for (const el of pending) {
      if (el.getBoundingClientRect().top < 0) reveal(el, false);
    }
  };
  const onScroll = () => {
    if (!frame) frame = requestAnimationFrame(onFrame);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll, { passive: true });
  onFrame();
  // Last, when every element has its start state: the rules in motion.css need this attribute.
  root.setAttribute("data-motion", "on");

  return () => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onScroll);
    if (frame) cancelAnimationFrame(frame);
    observer.disconnect();
    for (const timer of timers) clearTimeout(timer);
    for (const el of document.querySelectorAll<HTMLElement>("[data-mo]")) clear(el);
    root.removeAttribute("data-motion");
    if (header) {
      header.style.removeProperty("--mo-progress");
      header.removeAttribute("data-scrolled");
    }
  };
}

export function MotionRoot() {
  const pathname = usePathname();
  const reduced = useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia(REDUCED).matches,
    // The server can't know; the effect below runs in the browser only.
    () => false,
  );

  useEffect(() => {
    markSiteOpened();
  }, []);

  // WHY per path: a new page brings new elements. The effect ends the old page's watching and
  // starts again on what is on screen now.
  useEffect(() => {
    // The media query is asked again here: during hydration `reduced` is the server's guess.
    if (reduced || window.matchMedia(REDUCED).matches) return;
    if (!("IntersectionObserver" in window)) return;
    return startMotion();
  }, [pathname, reduced]);

  return null;
}

export default MotionRoot;
