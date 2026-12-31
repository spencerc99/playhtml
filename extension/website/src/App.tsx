// ABOUTME: Homepage for wewere.online
// ABOUTME: Single-page landing — hero with downloads, three pull-quote beats with living elements, guestbook

import {
  Suspense,
  lazy,
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import {
  InkLiveTrails,
  maxGrowingTrails,
} from "@movement/components/InkLiveTrails";
import { LiveIndicator } from "@movement/components/LiveIndicator";
import { WordmarkClock } from "@movement/components/WordmarkClock";
import { LIVE_CURSOR_CLICK_SETTINGS } from "@movement/components/clickDefaults";
import {
  getAccumulationEvictions,
  useCursorTrails,
} from "@movement/hooks/useCursorTrails";
import { summarizeActiveLocations } from "@movement/utils/eventUtils";
import { useLiveEvents } from "@movement/hooks/useLiveEvents";
import { useAccumulatedEvents } from "@movement/hooks/useAccumulatedEvents";
import { PresenceIndicator } from "./components/PresenceIndicator";
import { Bench } from "./components/Bench";
import { CoffeeMachine } from "./components/CoffeeMachine";
import { DownloadGate } from "./components/DownloadGate";
import { TrainCrossing } from "./components/TrainCrossing";
import { WikipediaDemo } from "./components/WikipediaDemo";
import {
  CHANGELOG_URL,
  COLLAGES_URL,
  isNavigationPathActive,
  LIVE_PORTRAIT_URL,
} from "./navigation";
import styles from "./App.module.scss";

const LazyAuraGuestbook = lazy(() =>
  import("./components/AuraGuestbook").then(({ AuraGuestbook }) => ({
    default: AuraGuestbook,
  })),
);

const ALIVE_INTERNET_ESSAY_URL =
  "https://news.spencer.place/p/alive-internet-theory";
const BENCHES_ESSAY_URL =
  "https://news.spencer.place/p/the-internet-has-no-benches";

const DISCORD_INVITE = "https://discord.gg/SKbsSf4ptU";
// Email assembled at click-time so scrapers don't see a literal mailto: in the
// HTML. Spencer was getting a lot of bot mail off the plain mailto link.
const HELP_EMAIL_USER = "hi";
const HELP_EMAIL_DOMAIN = "spencer.place";
const HELP_EMAIL_SUBJECT = "help build we were online";
const PARTNER_EMAIL_SUBJECT = "make our site feel inhabited";

// Same scraper-safe pattern as the help-build CTA: assemble the mailto at
// click time so no literal address sits in the HTML.
function openHelpEmail(subject: string) {
  const addr = `${HELP_EMAIL_USER}@${HELP_EMAIL_DOMAIN}`;
  window.location.href = `mailto:${addr}?subject=${encodeURIComponent(subject)}`;
}

function BrowserWindow({
  label,
  children,
  bodyClassName,
}: {
  label: string;
  children: ReactNode;
  bodyClassName?: string;
}) {
  return (
    <div className={styles.browserWindow}>
      <div className={styles.browserBar}>
        <span className={styles.browserDots} aria-hidden="true">
          <span className={styles.browserDot} />
          <span className={styles.browserDot} />
          <span className={styles.browserDot} />
        </span>
        <span className={styles.browserLabel}>{label}</span>
      </div>
      <div className={bodyClassName}>{children}</div>
    </div>
  );
}

function RisoTexture() {
  return (
    <svg
      width="100%"
      height="100%"
      style={{
        position: "absolute",
        inset: 0,
        opacity: 0.7,
        pointerEvents: "none",
        mixBlendMode: "multiply",
      }}
    >
      <defs>
        <filter id="noise">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.9"
            numOctaves="3"
            stitchTiles="stitch"
          />
          <feColorMatrix
            type="matrix"
            values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 2 -1"
          />
        </filter>
        <filter id="grain">
          <feTurbulence
            type="turbulence"
            baseFrequency="0.5"
            numOctaves="2"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncA type="discrete" tableValues="0 0.2 0.3 0.4" />
          </feComponentTransfer>
        </filter>
      </defs>
      <rect width="100%" height="100%" filter="url(#noise)" />
      <rect
        width="100%"
        height="100%"
        filter="url(#grain)"
        style={{ opacity: 0.3 }}
      />
    </svg>
  );
}

function LazyOnVisible({
  children,
  fallback,
  rootMargin = "600px",
}: {
  children: ReactNode;
  fallback?: ReactNode;
  rootMargin?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (isVisible) return;
    const root = rootRef.current;
    if (!root) return;
    if (!("IntersectionObserver" in window)) {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setIsVisible(true);
        observer.disconnect();
      },
      { rootMargin },
    );
    observer.observe(root);
    return () => observer.disconnect();
  }, [isVisible, rootMargin]);

  return <div ref={rootRef}>{isVisible ? children : fallback}</div>;
}

// Deep enough that trails stay on screen for minutes (don't age off the window
// while you're watching). A live trail leaves only when its events finally fall
// out of this rolling buffer.
const EVENT_LIMIT = 500;

const TRAIL_SETTINGS = {
  trailOpacity: 0.5,
  // Live trails use each participant's own cursor color (stable across the
  // continuous re-derivation the stream triggers). Randomized colors would
  // reshuffle every batch since they're assigned by array-order index.
  randomizeColors: false,
  filters: [],
  pidFilter: "",
  eventFilter: { move: true, click: true, hold: false, cursor_change: false },
  trailStyle: "chaotic" as const,
  chaosIntensity: 0.6,
  trailAnimationMode: "natural" as const,
  maxConcurrentTrails: 5,
  overlapFactor: 1,
  minGapBetweenTrails: 0.1,
  documentSpace: false,
  // One trail per participant+url. Without this a group that splits into
  // multiple >5min-gap segments emits several trails sharing the same id,
  // producing duplicate React keys (React warns "two children with the same
  // key") and the resulting intermittent disappearing/flickering trails.
  singleSegmentPerGroup: true,
};

const ANIMATION_SETTINGS = {
  strokeWidth: 5,
  pointSize: 4,
  trailOpacity: 0.5,
  animationSpeed: 1.0,
  ...LIVE_CURSOR_CLICK_SETTINGS,
};

export default function App() {
  const [viewportSize, setViewportSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });

  // Live stream: starts from the server's recent-event replay, then accumulates
  // new events over the session (capped at EVENT_LIMIT). The trail cycle grows
  // with the event time span, unlike the old fixed one-shot snapshot.
  const { events, connected } = useLiveEvents({
    maxEvents: EVENT_LIMIT,
  });

  useEffect(() => {
    // On phones the address bar slides away on the first scroll, which
    // resizes the window taller. Re-measuring then rebuilds every trail at the
    // new height and visibly stretches the portrait mid-scroll, so touch
    // screens only re-measure when the width changes (a rotation).
    const touch = window.matchMedia("(pointer: coarse)");
    let lastWidth = window.innerWidth;
    const onResize = () => {
      if (touch.matches && window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Keep each live trail's full point history as the event window slides, so
  // trails grow and persist instead of shrinking/shifting/vanishing when their
  // earliest events age off the stream cap. A group's events are freed when its
  // trail no longer needs them (InkLiveTrails reports the id).
  const evictIdsRef = useRef<Set<string>>(new Set());
  const accumulatedEvents = useAccumulatedEvents(events, {
    maxGroups: maxGrowingTrails(),
    evictIdsRef,
  });
  const { trailStates } = useCursorTrails(
    accumulatedEvents,
    viewportSize,
    TRAIL_SETTINGS,
  );

  const handleTrailsRemoved = useCallback(
    (ids: string[]) => {
      const active = new Set(trailStates.map(({ trail }) => trail.id));
      for (const groupId of getAccumulationEvictions(ids, active)) {
        evictIdsRef.current.add(groupId);
      }
    },
    [trailStates],
  );

  // Recent activity, from the raw event stream (not the capped drawn trails):
  // how many people, and the geographic spread of their timezones.
  const activity = useMemo(() => summarizeActiveLocations(events), [events]);

  const currentPath = window.location.pathname;

  return (
    <div className={styles.page}>
      <div className={styles.trails}>
        {/* Trails are on the first screen, so their canvas covers that and not
            the whole page, which can be too tall for the GPU. The rest is room
            for lines and rings that reach past the bottom edge. */}
        <div
          className={styles.firstScreenTrails}
          style={{ height: viewportSize.height * 1.2 }}
        >
          {/* Stays even when nobody is moving: the trails on it would go too. */}
          <InkLiveTrails
            trailStates={trailStates}
            showClickRipples
            onTrailsRemoved={handleTrailsRemoved}
            settings={ANIMATION_SETTINGS}
          />
        </div>
        <RisoTexture />
        {/* People-count and live clock pinned to the bottom of the first
            screen (the portrait area); they scroll away with the page. */}
        <div className={styles.firstScreenMeta}>
          <LiveIndicator
            connected={connected}
            peopleCount={activity.people}
            timezones={activity.timezones}
            continents={activity.continents}
          />
          {/* Live current date + time in the wordmark style (desktop only). */}
          <span className={styles.firstScreenClock}>
            <WordmarkClock />
          </span>
        </div>
      </div>

      <div className={styles.content}>
        <nav className={styles.siteNav} aria-label="Site navigation">
          <a
            aria-current={
              isNavigationPathActive(currentPath, COLLAGES_URL)
                ? "page"
                : undefined
            }
            href={COLLAGES_URL}
          >
            collages
          </a>
          <a
            aria-current={
              isNavigationPathActive(currentPath, LIVE_PORTRAIT_URL)
                ? "page"
                : undefined
            }
            href={LIVE_PORTRAIT_URL}
          >
            live portrait
          </a>
          <a
            aria-current={
              isNavigationPathActive(currentPath, CHANGELOG_URL)
                ? "page"
                : undefined
            }
            href={CHANGELOG_URL}
          >
            changelog
          </a>
        </nav>

        <section className={styles.hero}>
          <h1 className={styles.wordmark}>we were online</h1>
          <p className={styles.tagline}>
            turning the internet into a living, shared space
          </p>
          <div
            className={`${styles.siteCard} ${styles.siteCardTeal}`}
            can-spin="true"
            id="wewere-site-card-1"
          >
            the cursor trails are from real people browsing
          </div>
          <div
            className={`${styles.siteCard} ${styles.siteCardRust}`}
            can-spin="true"
            id="wewere-site-card-2"
          >
            install the extension to try it out!
          </div>
          <DownloadGate />
          <span
            className={styles.scrollCue}
            aria-hidden="true"
          >
            <svg
              className={styles.scrollCueMark}
              viewBox="0 0 72 48"
              aria-hidden="true"
              focusable="false"
            >
              <path
                className={styles.scrollCueTrail}
                d="M8 10 C 23 16, 16 30, 34 32 S 54 26, 55 38"
              />
              <path
                className={styles.scrollCueArrow}
                d="M45 30 L55 39 L65 30"
              />
            </svg>
          </span>
        </section>

        <section className={styles.section} id="homepage-essay">
          <div className={styles.essayBlock}>
            <p>
              It's controversial to have hope for the internet these days.{" "}
              <a
                href="https://en.wikipedia.org/wiki/Dead_Internet_theory"
                target="_blank"
                rel="noopener noreferrer"
              >
                Dead internet theory
              </a>{" "}
              has entered mainstream discourse as AI social accounts multiply
              and compete for what flavor of slop comes after Italian brainrot.
            </p>

            <p>
              But there's so much life around us, still thriving on the open
              Internet. From rural{" "}
              <a
                href="https://forum.melonland.net/"
                target="_blank"
                rel="noopener noreferrer"
              >
                forums
              </a>
              ,{" "}
              <a
                href="https://merveilles.town/about"
                target="_blank"
                rel="noopener noreferrer"
              >
                towns
              </a>
              , and{" "}
              <a
                href="https://playhtml.fun/fridge"
                target="_blank"
                rel="noopener noreferrer"
              >
                fridge walls
              </a>{" "}
              to community-run{" "}
              <a
                href="http://wikipedia.org/"
                target="_blank"
                rel="noopener noreferrer"
              >
                encyclopedias
              </a>{" "}
              and{" "}
              <a
                href="https://www.openstreetmap.org/communities"
                target="_blank"
                rel="noopener noreferrer"
              >
                maps
              </a>
              , pockets of humanity continue to flourish despite (&amp; perhaps
              now, in part, in spite) of these existential fears.
            </p>

            <p>
              So why does it still feel so lonely when we browse the Internet?
            </p>

            <div className={`${styles.marginalia} ${styles.marginaliaLeft}`}>
              <aside className={styles.marginaliaAside}>
                <Bench id="wewere-bench" />
              </aside>
              <p className={styles.benchesLine}>
                I think it's because{" "}
                <a
                  href={BENCHES_ESSAY_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  the Internet has no benches
                </a>
                .
              </p>
            </div>

            <p>
              One of my favorite things about walking around in the real world
              is the causal sharing of space with other people. We share a look
              when something funny happens or help out when a stranger trips.
              Sometimes these spontaneous encounters become meaningful
              encounters that stay with us.
            </p>

            <div className={styles.marginalia}>
              <p>
                The Internet has none of this. Online, we're forced to perform
                or consume. We have all this life around us on the web, but we
                can't feel it.
              </p>
              <aside className={styles.marginaliaAside}>
                <CoffeeMachine id="wewere-coffee" />
              </aside>
            </div>

            <p>
              <em>
                <b style={{ fontSize: "1.1em" }}>we were online</b>
              </em>{" "}
              is an online multiplayer world—part game, artwork, and tool—that
              turns the existing Internet into a living, shared world, actively
              shaped by its inhabitants.
            </p>

            <p>
              Built on <a href="https://playhtml.fun/">playhtml</a>, an
              open-source library for creating shared experiences, the game is
              designed to be customized and extended by its players. Individual
              websites can create interactions that respond to live events on
              other websites and change behavior depending on a user’s history
              and personality.
            </p>

            <p>
              Isolated browsing becomes the site of serendipitous encounters as
              everything becomes material for connection. Assets, buttons, and
              other components can be created, grown, moved, taken, and gifted.
              Pages show wear as people pass through and use them. Cursors
              become digital appendages for bumping into others.
            </p>

            <p>
              Instead of a new social platform, I'm invested in helping the
              existing Internet we already live in{" "}
              <a
                href={ALIVE_INTERNET_ESSAY_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                come to life
              </a>{" "}
              with our presence — one we can shape together, piece by piece. Not
              as users, but as neighbors and stewards nurturing a home for
              generations to come.
            </p>
          </div>
          <br />
          <DownloadGate />
        </section>

        <div className={styles.transitionDivider} aria-hidden="true">
          <span className={styles.transitionRule} />
          <span className={styles.transitionLabel}>
            make the internet feel alive
          </span>
          <span className={styles.transitionRule} />
        </div>

        <section className={styles.featureRows}>
          <div className={styles.featureCards}>
            <div className={styles.featureCard}>
              <BrowserWindow
                label="your portrait"
                bodyClassName={styles.featureCardFrame}
              >
                <img
                  className={styles.featureCardImage}
                  src="/home/cursor-portrait.jpg"
                  alt="A dense self-portrait drawn from browsing: overlapping cursor trails in purple, blue, red, and green, with concentric rings marking clicks and dark strokes marking keypresses"
                  loading="lazy"
                  decoding="async"
                />
              </BrowserWindow>
              <h3 className={styles.featureCardTitle}>make a cursor portrait</h3>
              <p className={styles.featureCardBody}>
                Your trails, clicks, and keypresses become a self-portrait of
                your time online. Contribute them to a collective portrait,
                transforming this traditional surveillance material into
                expression (fully anonymized).
              </p>
            </div>

            <div className={styles.featureCard}>
              <BrowserWindow
                label="new tab · how you browsed"
                bodyClassName={styles.featureCardFrame}
              >
                <img
                  className={styles.featureCardImage}
                  src="/home/history-week.jpg"
                  alt="The history page for a week: 18 hours 35 minutes of browsing across 973 pages, a bar of the most-visited sites, and a list of notable new sites explored for the first time"
                  loading="lazy"
                  decoding="async"
                />
              </BrowserWindow>
              <h3 className={styles.featureCardTitle}>review your browsing</h3>
              <p className={styles.featureCardBody}>
                A history page that shows where your time went: the rabbit holes
                you followed, the smaller places beyond your busiest roads where
                you settled in, and a cursor portrait from each day.
              </p>
            </div>

            <div className={styles.featureCard}>
              <BrowserWindow
                label="internet scraps"
                bodyClassName={styles.featureCardFrame}
              >
                <img
                  className={styles.featureCardImage}
                  src="/home/scraps-all.jpg"
                  alt="A dense collage of images, buttons, icons, and screenshots collected while browsing, layered across the page"
                  loading="lazy"
                  decoding="async"
                />
              </BrowserWindow>
              <h3 className={styles.featureCardTitle}>collect internet scraps</h3>
              <p className={styles.featureCardBody}>
                The images, buttons, icons, and cursors you pass become a visual
                browsing history. Search them, filter by site, and trace any
                scrap back to the page it came from.
              </p>
            </div>

            <div className={styles.featureCard}>
              <BrowserWindow
                label="untitled"
                bodyClassName={styles.featureCardFrame}
              >
                <img
                  className={styles.featureCardImage}
                  src="/home/browsing-collage.jpg"
                  alt="A collage of found browsing materials: leather boots stepping across a sunset painting, chrome pipes and a faucet winding between them, blue tape rolls, and a minion in a sea of cartoon eyeballs"
                  loading="lazy"
                  decoding="async"
                />
              </BrowserWindow>
              <h3 className={styles.featureCardTitle}>
                turn browsing into art supplies
              </h3>
              <p className={styles.featureCardBody}>
                Use your scraps as collage material and turn browsing into a
                creative act. Each piece remembers the page it came from and
                becomes an ode to your rabbit holes.{" "}
                <a className={styles.featureCardLink} href={COLLAGES_URL}>
                  View collages from the community →
                </a>
              </p>
            </div>
          </div>

          <div className={styles.featureRow}>
            <div className={styles.featureMedia}>
              <BrowserWindow label="en.wikipedia.org/wiki/Rabbit_hole">
                <WikipediaDemo />
              </BrowserWindow>
            </div>
            <div className={styles.featureText}>
              <h2 className={styles.featureHeading}>
                wikipedia feels inhabited
              </h2>
              <p className={styles.featureBody}>
                Live cursors, article chat, and link patina turn reading into a
                place where you can cross paths with other visitors and follow
                each other down rabbit holes.
              </p>
              <p className={styles.featureAside}>
                Wikipedia is the first. If you steward an aligned organization
                or community site,{" "}
                <button
                  type="button"
                  className={styles.featureAsideLink}
                  onClick={(e) => {
                    openHelpEmail(PARTNER_EMAIL_SUBJECT);
                    e.currentTarget.blur();
                  }}
                >
                  let's make your corner of the web feel inhabited too →
                </button>
              </p>
            </div>
          </div>
        </section>

        <section className={styles.comingSoon}>
          <div className={styles.comingSoonHeader}>
            <h2 className={styles.featureHeading}>what's coming</h2>
            <span className={styles.cautionStripe} aria-hidden="true" />
          </div>
          <div className={styles.comingSoonGrid}>
            <div className={`${styles.comingCard} ${styles.comingCardB}`}>
              <div className={styles.browserWindow}>
                <div className={styles.browserBar}>
                  <span className={styles.browserDots} aria-hidden="true">
                    <span className={styles.browserDot} />
                    <span className={styles.browserDot} />
                    <span className={styles.browserDot} />
                  </span>
                  <span className={styles.browserLabel}>somewhere kind</span>
                  <span className={styles.statusChip}>SOON</span>
                </div>
                <div className={styles.comingThumbFrame}>
                  <img
                    className={styles.comingThumb}
                    src="/home/letter-prototype.jpg"
                    alt="A pink letter card tucked into a web page, opening with a handwritten salutation and dated in the corner"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
              </div>
              <h3 className={styles.comingTitle}>letters to a website</h3>
              <p className={styles.comingBody}>
                tuck a sealed letter into a page for the next person to find and
                share why the website was meaningful to you.
              </p>
            </div>

            <div className={`${styles.comingCard} ${styles.comingCardC}`}>
              <div className={styles.browserWindow}>
                <div className={styles.browserBar}>
                  <span className={styles.browserDots} aria-hidden="true">
                    <span className={styles.browserDot} />
                    <span className={styles.browserDot} />
                    <span className={styles.browserDot} />
                  </span>
                  <span className={styles.browserLabel}>somewhere sloppy</span>
                  <span className={styles.statusChip}>SOON</span>
                </div>
                <div className={styles.comingThumbFrame}>
                  <img
                    className={styles.comingThumb}
                    src="/home/quarantine-tape.jpg"
                    alt="A listicle article crossed over with yellow and red caution tape reading AI SLOP and SEO SPAM"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
              </div>
              <h3 className={styles.comingTitle}>AI slop tape</h3>
              <p className={styles.comingBody}>
                Tape off pages and content that are AI-generated slop or SEO
                spam. Help keep our web clean!
              </p>
            </div>
          </div>
          <div className={styles.comingSoonCommute}>
            <TrainCrossing variant="compact" />
          </div>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionHeading}>leave a mark</h2>
          <LazyOnVisible
            fallback={<div style={{ minHeight: 720 }} aria-hidden="true" />}
          >
            <Suspense
              fallback={<div style={{ minHeight: 720 }} aria-hidden="true" />}
            >
              <LazyAuraGuestbook id="wewere-online-guestbook" />
            </Suspense>
          </LazyOnVisible>
        </section>

        <section className={`${styles.section} ${styles.helpBuild}`}>
          <p className={styles.helpBuildLead}>
            want to make this world with us?
          </p>
          <p className={styles.helpBuildBody}>
            I'm looking for people who want to help build this together.
            Designers, artists, writers, all internet hopefuls welcome.
          </p>
          <div className={styles.helpBuildActions}>
            <a
              href={DISCORD_INVITE}
              target="_blank"
              rel="noopener noreferrer"
              className={`${styles.helpBuildCta} ${styles.helpBuildCtaPrimary}`}
            >
              join the playhtml discord
            </a>
            <button
              type="button"
              className={styles.helpBuildEmailLink}
              onClick={(e) => {
                const addr = `${HELP_EMAIL_USER}@${HELP_EMAIL_DOMAIN}`;
                const href = `mailto:${addr}?subject=${encodeURIComponent(HELP_EMAIL_SUBJECT)}`;
                window.location.href = href;
                e.currentTarget.blur();
              }}
              aria-label="email spencer"
            >
              or email directly →{" "}
              <span className={styles.helpBuildEmailAddr}>
                {HELP_EMAIL_USER}
                <span aria-hidden="true"> [at] </span>
                <span className={styles.srOnly}>@</span>
                {HELP_EMAIL_DOMAIN}
              </span>
            </button>
          </div>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionHeading}>
            {" "}
            open questions I'm exploring:
          </h2>
          <ol className={styles.openQuestions}>
            <li>
              How do you foster{" "}
              <a
                href="https://www.are.na/omayeli-arenyeka/solidarity-on-the-web"
                target="_blank"
                rel="noopener noreferrer"
              >
                solidarity on the web
              </a>
              ?
            </li>
            <li>
              What makes a digital space feel safe for you to express yourself
              and how much of yourself do you need to reveal to feel genuinely
              connected to a stranger online?
            </li>
            <li>
              How can it feel genuinely good and meaningful to spend time online
              without veering into addiction?
            </li>
            <li>
              What can serve as a{" "}
              <a
                href="https://www.poetryfoundation.org/poetrymagazine/articles/60484/the-third-thing"
                target="_blank"
                rel="noopener noreferrer"
              >
                "third thing"
              </a>{" "}
              to help us find "joint rapture"?
            </li>
          </ol>
          <h2 className={styles.sectionHeading}>read more</h2>
          <ul className={styles.linkList}>
            <li>
              <a
                href={ALIVE_INTERNET_ESSAY_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                Alive Internet Theory
              </a>{" "}
              — on how we'll never let the Internet die
            </li>
            <li>
              <a
                href={BENCHES_ESSAY_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                The Internet Has No Benches
              </a>{" "}
              — on the missing third places of the web
            </li>
          </ul>
        </section>

        <footer className={styles.footer}>
          <p>
            stewarded by{" "}
            <a
              href="https://spencer.place"
              target="_blank"
              rel="noopener noreferrer"
            >
              spencer
            </a>
            , built on{" "}
            <a
              href="https://playhtml.fun/"
              target="_blank"
              rel="noopener noreferrer"
            >
              playhtml
            </a>
          </p>
          <p>
            contact <a href="mailto:hi@spencer.place">hi@spencer.place</a> with
            questions, provocations, ideas
          </p>
        </footer>
      </div>

      <PresenceIndicator />
    </div>
  );
}
