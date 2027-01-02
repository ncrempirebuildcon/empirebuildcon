/**
 * /projects: every published project, filterable in the URL (board NoirProjects; task 5.3).
 */
import type { Metadata } from "next";
import { Breadcrumbs } from "@/components/catalogue/ListControls";
import { ProjectListing } from "@/components/catalogue/ProjectListing";
import { parseFilters, PROJECT_SORTS, type SearchParams } from "@/lib/public/catalogue";
import { pageMetadata } from "@/lib/public/seo";

// A filtered list is the same page: its canonical is /projects (ARCHITECTURE §16).
// WHY a function: SITE_URL is read per request, not baked in at build time.
export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: "Projects",
    path: "/projects",
    fallbackDescriptions: [
      "Empire's projects in Uttar Pradesh, with prices, homes on offer, possession and registration details when available.",
    ],
  });
}

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const filters = parseFilters(await searchParams, PROJECT_SORTS);
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
      <Breadcrumbs items={[{ href: "/", label: "Home" }, { label: "Projects" }]} />
      <header className="flex flex-col gap-3">
        <p className="font-display text-eyebrow tracking-[0.28em] text-gold-400 uppercase">
          Our projects
        </p>
        <h1 className="font-display text-[clamp(32px,6vw,58px)] leading-tight font-semibold text-balance text-metallic">
          Projects in Uttar Pradesh
        </h1>
        <p className="max-w-[42em] text-lede text-body">
          Every card shows the price, the homes on offer, possession and registration details when
          available.
        </p>
      </header>
      <ProjectListing path="/projects" filters={filters} />
    </div>
  );
}
