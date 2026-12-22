/**
 * Headers that prove a request to the API comes from this web app (see src/proxy.ts and
 * apps/api/src/empire_api/middleware/edge_guard.py). Used by the /api/* proxy for browser calls
 * and by Server Components that call the API directly (e.g. the CMS session check).
 *
 * SECURITY: server-only. EDGE_PROXY_KEY must never be exposed as NEXT_PUBLIC_* or sent to the
 * browser. Without it (local development) no headers are added and the API uses the socket address.
 *
 * Where the visitor's IP comes from (D-061, found on Netlify staging on 22 Dec 2026):
 *   - On Netlify, proxy.ts runs inside an Edge Function. There Netlify reads its own
 *     `x-nf-client-connection-ip` header into `Netlify.context.ip` and removes the header before
 *     our code sees the request, so reading the header alone found nothing and every /api call
 *     was refused with 503. With the default setting we therefore take `Netlify.context.ip`
 *     first and keep the header as the fallback (Netlify Functions, where Server Components run,
 *     still pass it).
 *   - Both come from Netlify, never from the visitor: Netlify sets the header itself and
 *     overwrites any copy the visitor sent.
 *   - Any other CLIENT_IP_SOURCE_HEADER (for example `cf-connecting-ip` if Cloudflare ever
 *     proxies the site, RUNBOOK §4.4) is read on its own, without Netlify's context, because then
 *     Netlify only sees Cloudflare's address.
 */
export const EDGE_KEY_HEADER = "x-empire-edge-key";
export const CLIENT_IP_HEADER = "x-empire-client-ip";

/** Netlify's own client-IP header, and the default CLIENT_IP_SOURCE_HEADER. */
export const NETLIFY_IP_HEADER = "x-nf-client-connection-ip";

type NetlifyGlobal = { Netlify?: { context?: { ip?: unknown } | null } };

/** The client IP from Netlify's per-request context, when this code runs on Netlify. */
function netlifyContextIp(): string | undefined {
  try {
    const ip = (globalThis as NetlifyGlobal).Netlify?.context?.ip;
    return typeof ip === "string" && ip.trim() !== "" ? ip.trim() : undefined;
  } catch {
    // Outside a request Netlify's context getter may throw; then there is no context to read.
    return undefined;
  }
}

/** The visitor's IP as the hosting platform saw it, or undefined if the platform gave none. */
export function visitorIp(incoming: (name: string) => string | null): string | undefined {
  const source = (process.env.CLIENT_IP_SOURCE_HEADER || NETLIFY_IP_HEADER).trim().toLowerCase();
  if (source === NETLIFY_IP_HEADER) {
    const fromContext = netlifyContextIp();
    if (fromContext) return fromContext;
  }
  return incoming(source)?.trim() || undefined;
}

/** Edge headers for one request; `incoming` reads a header of the visitor's request. */
export function edgeHeaders(incoming: (name: string) => string | null): Record<string, string> {
  const key = process.env.EDGE_PROXY_KEY;
  if (!key) return {};
  const out: Record<string, string> = { [EDGE_KEY_HEADER]: key };
  const ip = visitorIp(incoming);
  if (ip) out[CLIENT_IP_HEADER] = ip;
  return out;
}
