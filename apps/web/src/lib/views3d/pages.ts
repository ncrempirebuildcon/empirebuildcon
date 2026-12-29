/**
 * Loads a packed 3D page on the server (index.ts lists them). Each page is its own chunk, read
 * only when somebody opens it.
 */
import "server-only";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

type Packed = { page: string; picture: string };

const PACKED: Readonly<Record<string, () => Promise<Packed>>> = {
  "signature-spaces/society": () => import("./signature-spaces/society"),
  "signature-spaces/homes": () => import("./signature-spaces/homes"),
};

async function load(slug: string, view: string): Promise<Packed | null> {
  const key = `${slug}/${view}`;
  return Object.hasOwn(PACKED, key) ? ((await PACKED[key]?.()) ?? null) : null;
}

/**
 * SECURITY: the page's own policy. It may run its one script (by hash) and use what is inside the
 * file; it can't call any address, not even this site's API. `sandbox` without
 * `allow-same-origin` also keeps it away from this site's cookies and storage, however it is
 * opened.
 */
export function viewPolicy(html: string): string {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  const hash = createHash("sha256").update(script, "utf8").digest("base64");
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src 'sha256-${hash}'`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export async function viewPage(
  slug: string,
  view: string,
): Promise<{ html: string; policy: string } | null> {
  const packed = await load(slug, view);
  if (!packed) return null;
  const html = gunzipSync(Buffer.from(packed.page, "base64")).toString("utf8");
  return { html, policy: viewPolicy(html) };
}

export async function viewPicture(slug: string, view: string): Promise<Uint8Array | null> {
  const packed = await load(slug, view);
  return packed ? new Uint8Array(Buffer.from(packed.picture, "base64")) : null;
}
