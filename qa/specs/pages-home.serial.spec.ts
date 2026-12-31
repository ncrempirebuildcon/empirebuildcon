/**
 * The CMS's "home" and "contact" pages on the website (task 5.5a, D-045): each is given blocks,
 * published and read at "/" and "/contact", then its blocks and publish state are put back.
 * Publishing leaves a first-publish date, a redirect claim on its path and audit rows behind;
 * that is harmless for system pages, which are never deleted.
 *
 * The home page's motion (D-067, DESIGN_SYSTEM §10) is checked here too, because the opening
 * curtain exists only over a published home page: it never blocks or hides content, with
 * motion, with reduced motion and without JavaScript.
 *
 * WHY the "serial" project (playwright.config.ts): other specs read "/" and "/contact" and expect
 * them as seeded, so this runs only after the main project has finished.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import { cleanup } from "../lib/cleanup";
import { apiCall, CMS_STATE, runId, seriousA11yViolations } from "../lib/auth";
import { drainOutbox } from "../lib/catalogue";

test.use({ storageState: CMS_STATE });
test.describe.configure({ mode: "serial" });

interface AdminBlock {
  type: string;
  data: Record<string, unknown>;
  is_visible: boolean;
}
interface AdminPage {
  id: string;
  slug: string;
  title: string;
  publish_state: string;
  blocks: AdminBlock[];
}

async function systemPage(page: Page, slug: string): Promise<AdminPage> {
  const list = await apiCall(page, "GET", `/api/v1/admin/pages?q=${slug}&per_page=50`);
  expect(list.status()).toBe(200);
  const { items } = (await list.json()) as { items: { id: string; slug: string }[] };
  const found = items.find((item) => item.slug === slug);
  expect(found, `the seeded "${slug}" page`).toBeTruthy();
  const detail = await apiCall(page, "GET", `/api/v1/admin/pages/${found?.id}`);
  expect(detail.status()).toBe(200);
  return (await detail.json()) as AdminPage;
}

async function putBlocks(page: Page, id: string, blocks: AdminBlock[]): Promise<void> {
  const saved = await apiCall(page, "PUT", `/api/v1/admin/pages/${id}/blocks`, {
    blocks: blocks.map(({ type, data, is_visible }) => ({ type, data, is_visible })),
  });
  expect(saved.status(), await saved.text()).toBe(200);
}

async function setPublished(page: Page, id: string, published: boolean): Promise<void> {
  const action = published ? "publish" : "unpublish";
  const response = await apiCall(page, "POST", `/api/v1/admin/pages/${id}/${action}`);
  expect(response.status(), await response.text()).toBe(200);
}

/**
 * Gives a system page blocks, publishes it, runs `check`, and always puts the blocks and publish
 * state back, even when a step or the check fails.
 */
async function withBlocks(
  page: Page,
  slug: string,
  blocks: AdminBlock[],
  check: () => Promise<void>,
): Promise<void> {
  const before = await systemPage(page, slug);
  expect(
    before.blocks.some((b) => JSON.stringify(b.data).includes("E2E")),
    `"${slug}" still holds blocks from an earlier failed run`,
  ).toBe(false);
  let failed = true;
  try {
    await putBlocks(page, before.id, blocks);
    await setPublished(page, before.id, true);
    await drainOutbox(page);
    await check();
    failed = false;
  } finally {
    await cleanup(failed, async () => {
      await putBlocks(page, before.id, before.blocks);
      await setPublished(page, before.id, before.publish_state === "published");
      await drainOutbox(page);
    });
  }
}

test("the home page shows its CMS blocks at /", async ({ page, browser }) => {
  const id = runId();
  await withBlocks(
    page,
    "home",
    [
      {
        type: "hero",
        data: { heading: `E2E home hero ${id}`, cta: { label: "See projects", href: "/projects" } },
        is_visible: true,
      },
      { type: "rich_text", data: { body: `E2E home text ${id}` }, is_visible: true },
    ],
    async () => {
      const visitorContext = await browser.newContext();
      const visitor = await visitorContext.newPage();
      const response = await visitor.goto("/");
      expect(response?.status()).toBe(200);
      await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(`E2E home hero ${id}`);
      await expect(visitor.getByText(`E2E home text ${id}`)).toBeVisible();
      await expect(visitor.getByText("Our new website is on its way")).toHaveCount(0);
      // The home page's title stands alone, without the "· Empire" suffix (task 5.6).
      expect(await visitor.title()).toBe("Home");
      await visitorContext.close();
    },
  );
});

/** A home page long enough that its last blocks start below the screen. */
function motionBlocks(id: string): AdminBlock[] {
  const filler = Array.from({ length: 6 }, (_, i) => `E2E motion paragraph ${i + 1}.`).join("\n\n");
  return [
    {
      type: "hero",
      data: {
        eyebrow: "[EYEBROW]",
        heading: `E2E motion hero ${id}`,
        subheading: "E2E motion subheading.",
        cta: { label: "E2E first", href: "/contact" },
      },
      is_visible: true,
    },
    {
      type: "columns",
      data: {
        heading: "E2E motion columns",
        columns: [
          { heading: "E2E one", body: "a" },
          { heading: "E2E two", body: "b" },
          { heading: "E2E three", body: "c" },
        ],
      },
      is_visible: true,
    },
    { type: "rich_text", data: { heading: "E2E motion text", body: filler }, is_visible: true },
    { type: "rich_text", data: { heading: "E2E motion more", body: filler }, is_visible: true },
    {
      type: "cta",
      data: { heading: `E2E motion end ${id}`, text: "E2E", label: "E2E last", href: "/contact" },
      is_visible: true,
    },
  ];
}

/** The element's computed transform ("none" when it is in its own place). */
function transformOf(locator: Locator): Promise<string> {
  return locator.evaluate((el) => getComputedStyle(el).transform);
}

test("the home page's motion never blocks or hides its content (D-067)", async ({
  page,
  browser,
}) => {
  const id = runId();
  await withBlocks(page, "home", motionBlocks(id), async () => {
    // 1. Motion on: the curtain is decoration, and content below the screen rises as it arrives.
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const visitor = await context.newPage();
    await visitor.goto("/");
    const curtain = visitor.getByTestId("intro-curtain");
    await expect(curtain).toHaveCount(1);
    await expect(curtain).toHaveAttribute("aria-hidden", "true");
    // It never takes a click, so the page under it works from the first moment.
    expect(await curtain.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
    await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(`E2E motion hero ${id}`);
    // The towers drawing fills the hero's second column (no picture) and is hidden from readers.
    await expect(visitor.getByTestId("hero-art")).toHaveAttribute("aria-hidden", "true");
    // It lifts by itself (CSS only) and is then gone.
    await expect(curtain).toBeHidden();

    await expect(visitor.locator("html")).toHaveAttribute("data-motion", "on");
    const last = visitor.locator("section", {
      has: visitor.getByRole("heading", { name: `E2E motion end ${id}` }),
    });
    // Below the screen it waits a little lower, still fully there (never faded or hidden).
    await expect(last).toHaveAttribute("data-mo", "pending");
    await expect(last).toBeVisible();
    expect(await last.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await last.scrollIntoViewIfNeeded();
    // Arrived: it is in its own place and no rule of the motion layer is left on it.
    await expect(visitor.locator("[data-mo]")).toHaveCount(0);
    expect(await transformOf(last)).toBe("none");
    const header = visitor.getByTestId("public-header");
    await expect(header).toHaveAttribute("data-scrolled", "");
    expect(
      Number(await header.evaluate((el) => el.style.getPropertyValue("--mo-progress"))),
    ).toBeGreaterThan(0.5);
    // axe on the page with motion on (after the movements have ended).
    expect(await seriousA11yViolations(visitor)).toEqual([]);

    // Coming back to home inside the visit: no second curtain.
    await visitor
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Projects" })
      .click();
    await expect(visitor).toHaveURL(/\/projects$/);
    await visitor.getByRole("link", { name: "Empire home" }).click();
    await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(`E2E motion hero ${id}`);
    await expect(visitor.getByTestId("intro-curtain")).toHaveCount(0);
    await context.close();

    // 2. Reduced motion: nothing moves and nothing waits; the page is simply there.
    const calm = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: "reduce",
    });
    const calmVisitor = await calm.newPage();
    await calmVisitor.goto("/");
    await expect(calmVisitor.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(calmVisitor.getByTestId("intro-curtain")).toBeHidden();
    await expect(calmVisitor.locator("html")).not.toHaveAttribute("data-motion", "on");
    await expect(calmVisitor.locator("[data-mo]")).toHaveCount(0);
    await expect(calmVisitor.locator(".mo-progress")).toBeHidden();
    const calmLast = calmVisitor.locator("section", {
      has: calmVisitor.getByRole("heading", { name: `E2E motion end ${id}` }),
    });
    expect(await transformOf(calmLast)).toBe("none");
    await calm.close();

    // 3. Without JavaScript: the curtain still lifts (CSS only) and every block is in place.
    const plain = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      javaScriptEnabled: false,
    });
    const plainVisitor = await plain.newPage();
    await plainVisitor.goto("/");
    await expect(plainVisitor.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(plainVisitor.getByTestId("intro-curtain")).toBeHidden();
    await expect(plainVisitor.locator("[data-mo]")).toHaveCount(0);
    const plainLast = plainVisitor.locator("section", {
      has: plainVisitor.getByRole("heading", { name: `E2E motion end ${id}` }),
    });
    await expect(plainLast).toBeVisible();
    expect(await transformOf(plainLast)).toBe("none");
    await plain.close();
  });
});

test("the contact page shows its CMS blocks under the forms, without a hero", async ({
  page,
  browser,
}) => {
  const id = runId();
  await withBlocks(
    page,
    "contact",
    [
      { type: "hero", data: { heading: `E2E contact hero ${id}` }, is_visible: true },
      {
        type: "rich_text",
        data: { heading: "Office hours", body: `E2E contact text ${id}` },
        is_visible: true,
      },
    ],
    async () => {
      const visitorContext = await browser.newContext();
      const visitor = await visitorContext.newPage();
      await visitor.goto("/contact");
      await expect(visitor.getByText(`E2E contact text ${id}`)).toBeVisible();
      await expect(visitor.getByText(`E2E contact hero ${id}`)).toHaveCount(0);
      await expect(visitor.getByRole("heading", { level: 1 })).toHaveCount(1);
      await visitorContext.close();
    },
  );
});
