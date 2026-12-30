/**
 * May search engines list this site? One answer for robots.txt (app/robots.ts) and for the robots
 * tag on every page (app/layout.tsx).
 *
 * WHY one place: at launch only robots.txt followed ALLOW_INDEXING. It allowed crawling while
 * every page still said `noindex`, so Google could read the site but not list it.
 *
 * Only ALLOW_INDEXING=true together with APP_ENV=production opens it; staging and development
 * stay out of search results whatever is set.
 */
export function indexingAllowed(): boolean {
  return process.env.ALLOW_INDEXING === "true" && process.env.APP_ENV === "production";
}
