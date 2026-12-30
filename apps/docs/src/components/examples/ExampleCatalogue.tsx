// ABOUTME: Renders the searchable catalogue of canonical examples, plus the newest community
// ABOUTME: sites from the gallery. The full sites list lives in the playhtml.fun gallery.

import { useEffect, useMemo, useState } from "react";
import {
  ARENA_CONTENTS_URL,
  filterExamples,
  isArenaContentsResponse,
  type SiteSummary,
} from "./catalogue";
import { loadGallerySites } from "./submittedSites";
import type { CatalogueExampleSummary } from "./examples";
import styles from "./examples.module.css";

type ExampleCatalogueProps = {
  examples: readonly CatalogueExampleSummary[];
};

// A scrolling ribbon of the newest sites. Everything else is in the gallery.
const NEWEST_SITES_SHOWN = 10;
const GALLERY_URL = "https://playhtml.fun/gallery/";

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12h13M13 7l5 5-5 5" />
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 5h5v5M19 5l-8 8" />
      <path d="M18 13v5H6V6h5" />
    </svg>
  );
}

function ExampleCard({ example }: { example: CatalogueExampleSummary }) {
  const labels = Array.from(
    new Set([...example.capabilities, ...example.tags]),
  ).slice(0, 3);

  return (
    <article className={styles.card} data-source="example">
      <div className={styles.cardBody}>
        <div className={styles.cardMeta}>
          <span className={`${styles.sourceBadge} ${styles.exampleBadge}`}>
            {example.kind === "recipe" ? "Recipe" : "Docs demo"}
          </span>
          <span className={styles.difficulty}>{example.difficulty}</span>
        </div>
        <h2 className={styles.cardTitle}>{example.title}</h2>
        <p className={styles.cardDescription}>{example.description}</p>
        {labels.length > 0 && (
          <ul className={styles.tagList} aria-label="Topics">
            {labels.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        )}
      </div>

      <div className={styles.cardActions}>
        <a
          className={`${styles.primaryAction} sl-link-button primary`}
          href={example.docsHref}
        >
          {example.kind === "recipe" ? "Open example" : "View demo"}
          <ArrowIcon />
        </a>
        {example.remixId && (
          <a
            className={`${styles.secondaryAction} sl-link-button secondary`}
            href={`/docs/play#id=${encodeURIComponent(example.remixId)}`}
          >
            Remix
          </a>
        )}
      </div>
    </article>
  );
}

// One screenshot in the "Made with playhtml" ribbon; links to the site.
function SiteThumb({ site }: { site: SiteSummary }) {
  return (
    <a
      className={styles.ribbonItem}
      data-source="site"
      href={site.href}
      target="_blank"
      rel="noreferrer"
    >
      <span className={styles.ribbonShot}>
        {site.imageUrl ? (
          <img
            src={site.imageUrl}
            alt={site.imageAlt ?? `Screenshot of ${site.title}`}
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        ) : (
          <span className={styles.ribbonPlaceholder}>{site.hostname}</span>
        )}
      </span>
      <span className={styles.ribbonTitle}>{site.title}</span>
      {site.author && (
        <span className={styles.ribbonAuthor}>by {site.author}</span>
      )}
    </a>
  );
}

export function ExampleCatalogue({ examples }: ExampleCatalogueProps) {
  const [query, setQuery] = useState("");
  const [sites, setSites] = useState<SiteSummary[]>([]);
  const [sitesState, setSitesState] = useState<"loading" | "loaded" | "failed">(
    "loading",
  );

  useEffect(() => {
    const abortController = new AbortController();
    setSitesState("loading");

    async function loadSites() {
      try {
        const response = await fetch(ARENA_CONTENTS_URL, {
          signal: abortController.signal,
          headers: { Accept: "application/json" },
        });
        if (!response.ok) {
          throw new Error(`Are.na returned ${response.status}`);
        }

        const payload: unknown = await response.json();
        if (!isArenaContentsResponse(payload)) {
          throw new Error("Are.na returned an unexpected response");
        }
        if (!abortController.signal.aborted) {
          setSites(loadGallerySites(payload));
          setSitesState("loaded");
        }
      } catch {
        if (!abortController.signal.aborted) {
          // Sites kept in the repo still show without Are.na.
          setSites(loadGallerySites(null));
          setSitesState("failed");
        }
      }
    }

    void loadSites();
    return () => abortController.abort();
  }, []);

  const visibleExamples = useMemo(
    () => filterExamples(examples, query),
    [examples, query],
  );
  const newestSites = sites.slice(0, NEWEST_SITES_SHOWN);
  const showEmptyState = visibleExamples.length === 0;

  return (
    <section
      className={`${styles.catalogue} not-content`}
      aria-label="Examples catalogue"
    >
      {sitesState !== "loading" && newestSites.length > 0 && (
        <section className={styles.ribbon} aria-labelledby="sites-heading">
          <div className={styles.groupHeader}>
            <h2 id="sites-heading" className={styles.groupTitle}>
              Made with playhtml
            </h2>
            <a className={styles.showAll} href={GALLERY_URL}>
              From the gallery
              <ArrowIcon />
            </a>
          </div>
          <div className={styles.ribbonRow}>
            {newestSites.map((site) => (
              <SiteThumb key={site.id} site={site} />
            ))}
          </div>
        </section>
      )}

      <div className={styles.controls}>
        <label className={styles.searchLabel}>
          <span>Search examples</span>
          <span className={styles.searchField}>
            <SearchIcon />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="Try sound, physics, can-move…"
              aria-controls="examples-catalogue-results"
            />
          </span>
        </label>
      </div>

      <div id="examples-catalogue-results" className={styles.resultGroups}>
        {visibleExamples.length > 0 && (
          <section
            className={styles.resultGroup}
            aria-labelledby="examples-heading"
          >
            <div className={styles.groupHeader}>
              <h2 id="examples-heading" className={styles.groupTitle}>
                Examples
              </h2>
              <p className={styles.resultCount} aria-live="polite">
                {visibleExamples.length}{" "}
                {visibleExamples.length === 1 ? "example" : "examples"}
              </p>
            </div>
            <div className={styles.cardGrid}>
              {visibleExamples.map((example) => (
                <ExampleCard key={example.id} example={example} />
              ))}
            </div>
          </section>
        )}
      </div>

      {showEmptyState && (
        <div className={styles.emptyState}>
          <strong>No examples found.</strong>
          <span>Try another search.</span>
        </div>
      )}
    </section>
  );
}
