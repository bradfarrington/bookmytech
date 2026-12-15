import type { MetadataRoute } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { PRODUCTION_DOMAIN } from "@/lib/site";

// Served at /sitemap.xml and named in robots.ts. Only the public pages a
// customer or a prospective mechanic would land on from a search: signed-in
// areas, the booking steps past the first and tokened links are left out.
//
// URLs always use the production domain, whichever host serves this file:
// every other host sends noindex (lib/site.ts), so it must never advertise
// itself here.

const BASE = `https://${PRODUCTION_DOMAIN}`;

// Re-read the recruiting areas at most hourly.
export const revalidate = 3600;

const STATIC_PAGES: { path: string; priority: number }[] = [
  { path: "/", priority: 1 },
  { path: "/book", priority: 0.9 },
  { path: "/mechanics", priority: 0.8 },
  { path: "/mechanics/apply", priority: 0.6 },
  { path: "/help", priority: 0.5 },
  { path: "/cancellation-policy", priority: 0.3 },
  { path: "/terms", priority: 0.3 },
  { path: "/privacy", priority: 0.3 },
  { path: "/cookies", priority: 0.2 },
  { path: "/mechanic-agreement", priority: 0.2 },
  { path: "/delete-account", priority: 0.1 },
];

/**
 * Area recruitment pages (app/mechanics/[area-slug]), but only for areas an
 * admin has set up to recruit: a slug AND a recruitment headline. Seed and
 * pricing-zone areas ("Default", "Rural") have slugs too, and would otherwise
 * be advertised as "Become a mechanic in Default". Paused areas 404.
 */
async function areaPages(): Promise<MetadataRoute.Sitemap> {
  try {
    const { data, error } = await createAdminClient()
      .from("areas")
      .select("slug, status, recruitment_headline")
      .neq("status", "paused")
      .not("slug", "is", null)
      .not("recruitment_headline", "is", null);
    if (error || !data) return [];
    return data
      .filter((a) => a.slug && a.recruitment_headline?.trim())
      .map((a) => ({ url: `${BASE}/mechanics/${a.slug}`, priority: 0.6 }));
  } catch {
    // A sitemap without the area pages beats no sitemap.
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = STATIC_PAGES.map(({ path, priority }) => ({
    url: path === "/" ? BASE : `${BASE}${path}`,
    priority,
  }));
  return [...pages, ...(await areaPages())];
}
