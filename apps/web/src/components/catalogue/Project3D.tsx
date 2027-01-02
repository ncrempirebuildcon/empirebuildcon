"use client";

/**
 * The project's interactive 3D views (D-066): a picture and a button for each, and one open at a
 * time in a frame.
 *
 * WHY on tap: a 3D page is about 750 KB and keeps the phone's graphics chip busy. Nothing loads
 * until the visitor asks, and closing it frees the memory.
 *
 * COMPLIANCE (D-002, "Honest content"): the UP-RERA number, the portal and "Artist's impression"
 * stay on screen under the open view, also in full screen, because they are inside the same box.
 *
 * SECURITY: `sandbox` without allow-same-origin: the page can't reach this site's cookies, API or
 * DOM. The route's own CSP says the same (lib/views3d/pages.ts).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { view3dPath, type View3D } from "@/lib/views3d";

const BUTTON =
  "inline-flex min-h-11 items-center self-start rounded-pill border border-gold-500 px-5 font-semibold text-gold-300 hover:bg-gold-tint";

function noSubscribe(): () => void {
  return () => {};
}

function canDraw3D(): boolean {
  try {
    const context = document.createElement("canvas").getContext("webgl2");
    context?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(context);
  } catch {
    return false;
  }
}

export interface Project3DProps {
  slug: string;
  projectName: string;
  views: readonly View3D[];
  reraAuthority: string;
  reraNumber: string | null;
  portalUrl: string;
  portalName: string;
}

export function Project3D(props: Project3DProps) {
  const { slug, projectName, views, reraAuthority, reraNumber, portalUrl, portalName } = props;
  const [open, setOpen] = useState<View3D | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openers = useRef(new Map<string, HTMLButtonElement>());
  // WHY: true only in the browser after hydration, so no dead button shows without JavaScript.
  const hydrated = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  // iPhones have no full screen for a page element, so the button isn't offered there.
  const fullScreen = hydrated && document.fullscreenEnabled;

  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);

  function start(view: View3D) {
    if (canDraw3D()) setOpen(view);
    else setUnsupported(true);
  }

  function close() {
    const last = open?.key;
    if (document.fullscreenElement) void document.exitFullscreen();
    setOpen(null);
    // The opener is on the page again after this render.
    requestAnimationFrame(() => (last ? openers.current.get(last)?.focus() : undefined));
  }

  if (open) {
    return (
      <div
        ref={box}
        className="flex flex-col overflow-hidden rounded-card border border-gold-line bg-noir-900"
        data-testid="view-3d-open"
      >
        <div className="flex items-center gap-1 px-4 py-2 sm:gap-3">
          <p className="min-w-0 flex-1 font-semibold">{open.title}</p>
          {fullScreen ? (
            <button
              type="button"
              className="inline-flex min-h-11 shrink-0 items-center px-2 font-semibold text-gold-300"
              onClick={() =>
                void (document.fullscreenElement
                  ? document.exitFullscreen()
                  : box.current?.requestFullscreen())
              }
            >
              Full screen
            </button>
          ) : null}
          <button
            ref={closeButton}
            type="button"
            className="inline-flex min-h-11 shrink-0 items-center px-2 font-semibold text-gold-300"
            onClick={close}
          >
            Close<span className="sr-only"> the 3D view</span>
          </button>
        </div>
        <iframe
          src={view3dPath(slug, open.key)}
          title={`${projectName}: ${open.title} (interactive 3D)`}
          sandbox="allow-scripts"
          className="h-[70svh] min-h-[420px] w-full flex-1 border-0"
        />
        <p className="px-4 py-3 text-caption text-muted">
          Artist&apos;s impression. Furniture, finishes, trees and views are for illustration.{" "}
          {reraNumber?.trim() ? (
            <>
              {reraAuthority} {reraNumber} ·{" "}
              <a className="underline" href={portalUrl} target="_blank" rel="noopener noreferrer">
                {portalName}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </>
          ) : null}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="views-3d">
        {views.map((view) => (
          <li
            key={view.key}
            className="flex flex-col gap-3 overflow-hidden rounded-card border border-gold-line bg-noir-800 pb-4"
          >
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element -- WHY: next/image would keep a public copy in its cache after the project is unpublished. */}
              <img
                src={`${view3dPath(slug, view.key)}.webp`}
                alt={`${projectName}: ${view.title}, computer drawing`}
                width={960}
                height={540}
                loading="lazy"
                decoding="async"
                className="aspect-video w-full object-cover"
              />
              <span
                className="absolute bottom-2.5 left-2.5 rounded-md bg-noir-900/85 px-2.5 py-1 text-xs text-sand-200"
                data-testid="honest-label"
              >
                Artist&apos;s impression
              </span>
            </div>
            <div className="flex flex-1 flex-col gap-2 px-4">
              <h3 className="font-semibold">{view.title}</h3>
              <p className="flex-1 text-small text-body">{view.text}</p>
              {hydrated ? (
                <button
                  type="button"
                  ref={(node) => {
                    if (node) openers.current.set(view.key, node);
                    else openers.current.delete(view.key);
                  }}
                  className={BUTTON}
                  onClick={() => start(view)}
                >
                  {view.button}
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {unsupported ? (
        <p role="status" className="text-small text-body">
          This browser can&apos;t show 3D. Try a recent Chrome, Edge or Safari, or see the photos
          and floor plans on this page.
        </p>
      ) : null}
    </div>
  );
}

export default Project3D;
