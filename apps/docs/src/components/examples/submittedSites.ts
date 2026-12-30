// ABOUTME: Collects the gallery sites kept in this repo: one JSON file per site, plus its screenshot.
// ABOUTME: Files come from gallery submissions (see .github/workflows/gallery-submission.yml).

/// <reference types="vite/client" />
import {
  mapArenaSites,
  mergeSubmittedSites,
  type SiteSummary,
  type SubmittedSite,
} from "./catalogue";

const siteFiles = import.meta.glob<Omit<SubmittedSite, "slug" | "imageUrl">>(
  "./submittedSites/*.json",
  { eager: true, import: "default" },
);
const screenshots = import.meta.glob<string>("./submittedSites/*.jpg", {
  eager: true,
  query: "?url",
  import: "default",
});

export const submittedSites: SubmittedSite[] = Object.entries(siteFiles).map(
  ([path, site]) => ({
    ...site,
    slug: path.replace(/^.*\/|\.json$/g, ""),
    imageUrl: screenshots[path.replace(/\.json$/, ".jpg")],
  }),
);

/** Every community site, newest first: the Are.na channel plus submissions. */
export function loadGallerySites(arenaResponse: unknown): SiteSummary[] {
  return mergeSubmittedSites(mapArenaSites(arenaResponse), submittedSites);
}
