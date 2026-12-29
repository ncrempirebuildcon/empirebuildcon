/**
 * Interactive 3D views on the project page (D-066): nothing for a draft, pictures and buttons once
 * the project is published, one view at a time in a sandboxed frame with the RERA number beside
 * it, gone again after unpublishing. Also axe, the enforced CSP and 390 px.
 *
 * WHY one test: the views belong to a web address (`signature-spaces`, lib/views3d/index.ts), and
 * only one project at a time can have it. The test's own project takes the address and gives it
 * back, so it can run again on the same database. "Serial" because it needs its own events
 * delivered (drainOutbox) before it looks at the public page.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { apiCall, CMS_STATE, runId } from "../lib/auth";
import { catalogueProject, drainOutbox } from "../lib/catalogue";

test.use({ storageState: CMS_STATE });

const SLUG = "signature-spaces";

async function setSlug(page: Page, id: string, slug: string): Promise<void> {
  const res = await apiCall(page, "PATCH", `/api/v1/admin/projects/${id}`, { slug });
  expect(res.status(), await res.text()).toBe(200);
}

/** A run that stopped half-way leaves its project on the address. */
async function freeTheAddress(page: Page): Promise<void> {
  const res = await apiCall(page, "GET", `/api/v1/admin/projects?q=${SLUG}`);
  const { items } = (await res.json()) as { items: { id: string; slug: string }[] };
  const old = items.find((p) => p.slug === SLUG);
  if (!old) return;
  await apiCall(page, "POST", `/api/v1/admin/projects/${old.id}/unpublish`);
  await setSlug(page, old.id, `e2e-3d-${runId()}`);
  await drainOutbox(page);
}

test("3D views show only on the published project, in a frame that can reach nothing", async ({
  page,
}) => {
  await freeTheAddress(page);
  const project = await catalogueProject(page, { publish: false });
  await setSlug(page, project.id, SLUG);

  // COMPLIANCE: a draft's 3D pages don't exist for the public.
  for (const path of ["3d/society", "3d/homes", "3d/society.webp"]) {
    expect((await page.request.get(`/projects/${SLUG}/${path}`)).status(), path).toBe(404);
  }

  const publish = await apiCall(page, "POST", `/api/v1/admin/projects/${project.id}/publish`);
  expect(publish.status(), await publish.text()).toBe(200);

  const problems: string[] = [];
  const outside: string[] = [];
  page.on("console", (msg) => {
    if (msg.text().includes("Content Security Policy")) problems.push(msg.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (req.frame().parentFrame() && !["data:", "blob:"].includes(url.protocol)) {
      outside.push(url.pathname);
    }
  });

  await drainOutbox(page);
  await page.goto(`/projects/${SLUG}`);
  const section = page.locator("#view-3d");
  await expect(section.getByRole("heading", { name: "See it in 3D" })).toBeVisible();
  await expect(section.getByRole("listitem")).toHaveCount(2);
  await expect(section.getByTestId("honest-label")).toHaveText([
    "Artist's impression",
    "Artist's impression",
  ]);
  await section.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      section
        .getByRole("img")
        .evaluateAll((all) => all.every((img) => (img as HTMLImageElement).naturalWidth === 960)),
    )
    .toBe(true);
  expect(page.frames(), "nothing loads before the tap").toHaveLength(1);

  await section.getByRole("button", { name: "Open the 3D model" }).click();
  const open = page.getByTestId("view-3d-open");
  await expect(open).toContainText(project.rera);
  await expect(open).toContainText("Artist's impression");
  await expect(open.getByRole("link", { name: /up-rera\.in/ })).toBeVisible();
  await expect(open.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  const model = page.frameLocator('iframe[title*="The whole society"]');
  await expect(model.getByText("Location map")).toBeVisible();
  await expect(open.getByRole("button", { name: /^Close/ })).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .include("#view-3d")
    .exclude("iframe")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  await open.getByRole("button", { name: /^Close/ }).click();
  await expect(section.getByRole("button", { name: "Open the 3D model" })).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await section.getByRole("button", { name: "Start the walkthrough" }).click();
  const homes = page.frameLocator('iframe[title*="Inside a 2 BHK"]');
  await expect(homes.getByRole("button", { name: "3 BHK" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, "no sideways scroll").toBeLessThanOrEqual(0);

  expect(outside, "the frames load themselves and nothing else").toEqual([
    `/projects/${SLUG}/3d/society`,
    `/projects/${SLUG}/3d/homes`,
  ]);
  expect(problems).toEqual([]);

  // Opened on its own the page would show no RERA number: it leads to the project page.
  await page.goto(`/projects/${SLUG}/3d/society`);
  await expect(page).toHaveURL(new RegExp(`/projects/${SLUG}#view-3d$`));

  const off = await apiCall(page, "POST", `/api/v1/admin/projects/${project.id}/unpublish`);
  expect(off.status(), await off.text()).toBe(200);
  await drainOutbox(page);
  await expect
    .poll(async () => (await page.request.get(`/projects/${SLUG}/3d/society`)).status(), {
      timeout: 20_000,
    })
    .toBe(404);
  await setSlug(page, project.id, `e2e-3d-${runId()}`);
});
