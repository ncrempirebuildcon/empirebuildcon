/**
 * /projects/<slug>/3d/<view>: a project's interactive 3D page, for the frame on the project page.
 * /projects/<slug>/3d/<view>.webp: its picture. (D-066; lib/views3d/index.ts has the whole flow.)
 *
 * COMPLIANCE (D-002): both exist only while the project is published, because
 * `fetchPublicProject` answers a draft with 404. Opened on its own the page would show the
 * project without its UP-RERA number, so a visitor who opens the address goes to the project
 * page instead.
 */
import { NextResponse, type NextRequest } from "next/server";
import { fetchPublicProject } from "@/lib/public/api";
import { projectPath } from "@/lib/public/catalogue";
import { viewPage, viewPicture } from "@/lib/views3d/pages";

type Context = { params: Promise<{ slug: string; view: string }> };

// WHY private and one hour: a shared cache would go on serving it after the project is unpublished.
const CACHE = "private, max-age=3600";

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  const { slug, view } = await params;
  await fetchPublicProject(slug);

  const vary = { Vary: "Sec-Fetch-Dest" };
  if (request.headers.get("sec-fetch-dest") === "document") {
    return new NextResponse(null, {
      status: 307,
      headers: { ...vary, "Cache-Control": "no-store", Location: `${projectPath(slug)}#view-3d` },
    });
  }

  if (view.endsWith(".webp")) {
    const picture = await viewPicture(slug, view.slice(0, -".webp".length));
    if (!picture) return new NextResponse(null, { status: 404 });
    return new NextResponse(picture as BodyInit, {
      headers: { ...vary, "Content-Type": "image/webp", "Cache-Control": CACHE },
    });
  }

  const page = await viewPage(slug, view);
  if (!page) return new NextResponse(null, { status: 404 });
  return new NextResponse(page.html, {
    headers: {
      ...vary,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": CACHE,
      "Content-Security-Policy": page.policy,
      "X-Frame-Options": "SAMEORIGIN",
      "X-Robots-Tag": "noindex",
    },
  });
}
