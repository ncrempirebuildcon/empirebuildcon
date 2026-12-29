/**
 * Interactive 3D views of a project (D-066): which project has which, by the project's slug.
 *
 * How it works:
 *   1. Each view is one self-contained HTML page (its script, fonts and shapes are inside it),
 *      packed into a module next to this file by scripts/pack-3d-view.mjs.
 *   2. `/projects/<slug>/3d/<view>` serves it, only while the project is published
 *      (app/(site)/projects/[slug]/3d/[view]/route.ts).
 *   3. The project page shows a picture and a button for each view, and opens the page in a
 *      sandboxed frame (components/catalogue/Project3D.tsx).
 *
 * COMPLIANCE (D-002, D-060): a 3D view is advertising like any photo. WHY the pages are modules
 * and not files in public/: a public file can be opened by anyone with its address, also while
 * the project is a draft without its UP-RERA number.
 *
 * This file is safe to import from client code: it never pulls in the pages themselves.
 */
export interface View3D {
  key: string;
  title: string;
  text: string;
  button: string;
}

export const VIEWS_3D: Readonly<Record<string, readonly View3D[]>> = {
  "signature-spaces": [
    {
      key: "society",
      title: "The whole society",
      text: "Turn the three towers around, see each rooftop and the location map.",
      button: "Open the 3D model",
    },
    {
      key: "homes",
      title: "Inside a 2 BHK and a 3 BHK",
      text: "Walk from room to room in one typical home of each type.",
      button: "Start the walkthrough",
    },
  ],
};

/** The project's 3D views, or none. */
export function views3dFor(slug: string): readonly View3D[] {
  return Object.hasOwn(VIEWS_3D, slug) ? (VIEWS_3D[slug] as readonly View3D[]) : [];
}

export function view3dPath(slug: string, view: string): string {
  return `/projects/${encodeURIComponent(slug)}/3d/${view}`;
}

/** Where the website serves 3D pages and their pictures. proxy.ts leaves their CSP alone. */
export const VIEW_3D_PATH = /^\/projects\/[^/]+\/3d\/[^/]+$/;
