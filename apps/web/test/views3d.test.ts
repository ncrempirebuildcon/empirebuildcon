/**
 * The 3D views of a project (D-066): what is packed, the page's own policy, and who may see it.
 */
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const fetchPublicProject = vi.fn();
vi.mock("../src/lib/public/api", () => ({ fetchPublicProject }));

const { VIEWS_3D, VIEW_3D_PATH, view3dPath, views3dFor } = await import("../src/lib/views3d");
const { viewPage, viewPicture } = await import("../src/lib/views3d/pages");
const { GET } = await import("../src/app/(site)/projects/[slug]/3d/[view]/route");

const listed = Object.entries(VIEWS_3D).flatMap(([slug, views]) =>
  views.map((view) => [slug, view.key] as const),
);

function open(slug: string, view: string, dest?: string): Promise<Response> {
  const request = new NextRequest(new URL(view3dPath(slug, view), "https://empirebuildcon.com"), {
    headers: dest ? { "sec-fetch-dest": dest } : {},
  });
  return GET(request, { params: Promise.resolve({ slug, view }) });
}

beforeEach(() => {
  fetchPublicProject.mockReset();
  fetchPublicProject.mockResolvedValue({ slug: "signature-spaces" });
});

describe("the packed pages", () => {
  it.each(listed)("%s/%s has a page and a picture", async (slug, view) => {
    const page = await viewPage(slug, view);
    expect(page?.html.startsWith("<!DOCTYPE html>")).toBe(true);
    const picture = await viewPicture(slug, view);
    expect(
      Buffer.from(picture ?? [])
        .subarray(8, 12)
        .toString(),
    ).toBe("WEBP");
  });

  it.each(listed)("%s/%s may run its own script and reach nothing", async (slug, view) => {
    const page = await viewPage(slug, view);
    const scripts = [...(page?.html.matchAll(/<script>([\s\S]*?)<\/script>/g) ?? [])];
    expect(scripts).toHaveLength(1);
    const hash = createHash("sha256")
      .update(scripts[0]?.[1] ?? "")
      .digest("base64");
    expect(page?.policy).toContain(`script-src 'sha256-${hash}'`);
    expect(page?.policy).toContain("default-src 'none'");
    expect(page?.policy).toContain("sandbox allow-scripts;");
    expect(page?.policy).not.toMatch(/allow-same-origin|connect-src|script-src[^;]*unsafe/);
    expect(page?.html).not.toMatch(/<(?:script|link|img|iframe)[^>]+(?:src|href)=/);
  });

  it("unknown names find nothing", async () => {
    expect(views3dFor("constructor")).toEqual([]);
    expect(await viewPage("signature-spaces", "toString")).toBeNull();
    expect(await viewPage("another-project", "society")).toBeNull();
  });
});

describe("the route", () => {
  it("serves the frame with the page's own policy", async () => {
    const res = await open("signature-spaces", "society", "iframe");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
  });

  it.each(["society", "society.webp"])("sends a visitor who opens %s to the project", async (v) => {
    const res = await open("signature-spaces", v, "document");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("/projects/signature-spaces#view-3d");
  });

  it.each(["society", "homes.webp"])("COMPLIANCE: %s doesn't exist for a draft", async (v) => {
    fetchPublicProject.mockRejectedValue(new Error("NEXT_HTTP_ERROR_FALLBACK;404"));
    await expect(open("signature-spaces", v, "iframe")).rejects.toThrow("404");
  });

  it("answers 404 for a view the project doesn't have", async () => {
    expect((await open("signature-spaces", "garage", "iframe")).status).toBe(404);
    expect((await open("signature-spaces", "garage.webp", "image")).status).toBe(404);
  });
});

it("the proxy's path rule matches 3D pages only", () => {
  expect(VIEW_3D_PATH.test("/projects/signature-spaces/3d/society")).toBe(true);
  for (const path of [
    "/projects/signature-spaces",
    "/projects/signature-spaces/3d",
    "/projects/a/3d/b/c",
    "/admin/projects/a/3d/b",
  ]) {
    expect(VIEW_3D_PATH.test(path)).toBe(false);
  }
});
