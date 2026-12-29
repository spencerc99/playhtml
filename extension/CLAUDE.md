# Extension: "we were online"

Browser extension that collects anonymous browsing behavior (cursor movements, navigation, viewport, keyboard input) and creates artistic visualizations of internet usage. Built with WXT, React 19, and TypeScript.

## Commands

- `bun run dev`: WXT dev server with hot reload (Chrome)
- `bun run dev:firefox`: WXT dev server (Firefox)
- `bun run build`: Production build (Chrome)
- `bun run build:firefox`: Production build (Firefox)
- `bun run install:zen`: Build and install into Zen (macOS), for daily use of an unreleased build. See "Using a dev build in Zen".
- `bun run build:safari`: Production Manifest V3 build (Safari)
- `bun run test`: Run Vitest tests
- `bun run zip`: Package for Chrome Web Store
- `bun run zip:safari`: Package for Safari Web Extension Packager
- `bun run ios:safari`: Build Safari and open an iOS app project in Xcode for running on an iPhone (local prototype only, macOS + Xcode required; `APPLE_TEAM_ID` sets signing). `bun run ios:safari:simulator` instead compiles it for the Simulator with a local ad-hoc signature, which Safari needs before it will turn the extension on. Output lives in `publish/safari-ios-app` and never touches the macOS release.
- `bun run ios:safari:check`: End-to-end check of the iPhone app and Safari (`--skip-build` reuses the last build, `--only <TestClass>` runs one test). It uses its own Simulator, "WWO App Check", wiped before each test, because Safari keeps the extension's data when the app is reinstalled. Two UI tests (`ios/check/`, generated with `xcodegen`): `AppBrowserCheck` taps through the home screen, the in-app browser, typing an address, the presence pill, the popup, setup, the trails overlay and a relaunch; `SafariSyncCheck` turns the extension on in Settings, sets it up in Safari, then checks the app skips setup, shows Safari's scraps, and that a scrap deleted in the app disappears from Safari while the app's scraps appear there. The script then reads both sides' files in the shared App Group folder and checks they hold one identity. Needs network access; screenshots and recordings land in `publish/ios-app-check/screenshots`.
- `scripts/uploadSafariIOS.sh`: Archive the iOS app and upload it to TestFlight (same `APPLE_*` variables as the release, plus `BUILD_NUMBER`). The `iOS TestFlight` workflow runs it when an extension release PR merges (the same version-bump check as `Extension Release`), so internal testers get each release; run it by hand from the Actions tab ("Run workflow") for a build in between. The app icon comes from `ios/AppIcon-1024.png` (1024px, no transparency). The app's own home screen lives in `ios/app/` (`Main.html`, `Style.css`, `ViewController.swift`); the packaging script copies it over the packager's placeholder and inlines the extension's fonts into `Style.css`. Its links open in the app's own browser, which on iOS 18.4+ loads the bundled extension through `WKWebExtensionController` (content scripts, the toolbar popup as a sheet, and the extension's own pages); its storage is separate from Safari's. A service-worker background never starts in an app's `WKWebExtension`, so the packaging script rewrites the iOS manifest to a non-persistent background script (this also applies to Safari on iOS). Older iOS opens Safari instead. Launch with `-wwoOpen <url>` (for example `xcrun simctl launch <device> online.wewere.app -wwoOpen https://en.wikipedia.org/wiki/Cat`) to open the browser straight to a page.

Worker backend (in `worker/`):
- `cd worker && wrangler dev`: Local API server (localhost:8787)
- `cd worker && wrangler deploy`: Deploy to Cloudflare

### Using a dev build in Zen

Zen is compiled with Mozilla's signing requirement optional, so a dev build
needs no signing and stays installed across restarts.

1. Once per profile: open `about:config` and set
   `xpinstall.signatures.required` to `false`.
2. Run `bun run install:zen`. If Zen doesn't have the extension yet, it opens
   the install prompt: click **Add**.
3. After changes, run it again and restart Zen. It replaces the installed copy
   in the Zen profile, so there is nothing to click.

The build has the same extension ID as the store version, so it replaces that
version and keeps its identity and history. It also uses the production Worker
like any other build. Zen updates it to the store version once a higher version
number is released; to stay on the dev build, turn off automatic updates for the
extension in `about:addons`.

Regular Firefox ignores this setting and still needs a signed build.

## Releases

The extension ships independently of the core packages, mirroring the
changesets release-PR flow but on a separate cadence.

**Day-to-day:** `extension/PENDING.md` is a curated public changelog, not a
complete record of changes that ship in the extension. Add a bullet only when
a regular user can understand the outcome and is likely to notice or care
about it.

A change is usually changelog-worthy when it:

- Adds or removes a feature or capability.
- Meaningfully changes a common workflow or visible behavior.
- Fixes a problem that affects a substantial group of users.
- Requires users to take action or changes what they should expect.

Usually skip a bullet for:

- Copy, label, badge, or wording polish.
- Narrow bug or compatibility fixes that few users encounter.
- Small performance or reliability improvements without a noticeable outcome.
- Refactors, dependencies, tests, build changes, telemetry, and other internal
  maintenance.

A narrow fix can still deserve a bullet when its impact is significant and can
be explained plainly. If the release note needs implementation jargon or makes
the impact sound larger than it is, omit it.

Changes behind a feature in `FEATURE_CATALOG` follow its stage. A feature at
the `beta` stage (the closed-beta cohort can reach it) gets a bullet that starts
with `Beta [FEATURE_ID]: `, for example `- Beta [COMMUTE]: ...`, so beta testers
know what's new for them. A feature that is `internal` only gets no bullet; the
public changelog should never describe a feature nobody outside the team can
reach.

The label follows the production stage set in the admin dashboard, read from
the Worker's public `GET /feature-stages`, so nobody has to keep it in sync by
hand. The `Extension Changelog Check` workflow fails a PR whose `PENDING.md`
labels a released or internal feature as beta, or has a `Beta:` bullet that
names no feature. Release prep writes `Beta: ` while the feature is still in
beta and drops the label if it was released before the version ships. Check a
stage with `curl https://api.wewere.online/feature-stages`. `defaultStage` in
`shared/featureCatalog.ts` is only the fallback before the extension fetches
feature access; the release PR lists any that lag production.

When a change adds, removes, or changes a manifest permission in
`wxt.config.ts`, update the matching Chrome Web Store reviewer justification in
`STORE_LISTING.md`. Flag the required Privacy practices dashboard update in the
PR and release handoff. Do not describe Chrome as ready to publish or published
until the dashboard disclosure is saved and the publish API succeeds. Remove
stale justification copy and dashboard disclosures when a permission is
removed.

Write each bullet as final release-note copy for people who use the extension:

- Lead with what they can now do, what works better, or what problem no longer
  affects them.
- Use one short sentence in plain language.
- Include only details that help someone understand the change or use it.
- Do not mention filenames, functions, storage engines, schemas, migrations,
  message passing, retries, build systems, deployment, tests, PRs, or other
  implementation and maintainer details.
- Do not describe internal-only maintenance.

Changes under `extension/website/**` (wewere.online pages and visualizations)
and `extension/worker/**` deploy on their own and do NOT get PENDING bullets or
extension releases. If the change should show public media in release notes,
add the finished image or video under
`extension/website/public/changelog/media/` and reference it from
`PENDING.md`. Use normal Markdown images for photos/screenshots and the
`![video: Title](/changelog/media/file.mp4)` convention for videos. The public
changelog page renders those media references after release prep copies the
pending notes into `CHANGELOG.md`.

**What the bot does:**

- `.github/workflows/extension-release-prep.yml` runs on every push to `main`.
  When `PENDING.md` has any bullets, it (re)builds the `extension-release`
  branch with: bumped `package.json` (patch by default), prepended `CHANGELOG.md`
  entry, cleared `PENDING.md`. Opens or updates a PR titled
  `Release: @playhtml/extension v{version}`. Force-pushes the release branch
  on every prep cycle so the PR always reflects current `main`.
- Merging that PR to `main` triggers `.github/workflows/extension-release.yml`,
  which builds Chrome, Firefox, and Safari zips, submits Chrome through
  `scripts/submitChrome.mjs`, submits Edge through `scripts/submitEdge.mjs`,
  submits Firefox through `wxt submit`, packages and uploads the macOS Safari
  app to App Store Connect, and pushes a
  `@playhtml/extension@x.y.z` tag. Non-dry-run releases also announce the
  version in Discord with a link to the public changelog.
- Chrome, Edge and Firefox build and submit on Linux; only Safari waits for a
  macOS runner. When GitHub has no free macOS runner it drops that job after
  about 15 minutes, and `.github/workflows/extension-release-retry.yml`
  re-runs it (up to three times, five minutes apart). It only re-runs jobs
  that never got a runner, so a store that already took the version is never
  submitted to again.

**To bump minor or major instead of patch:** edit `extension/package.json`
on the release branch directly (in the GitHub PR UI is fine). The prep
workflow preserves any manual override that's higher than the auto-computed
patch bump.

**To skip a release entirely:** empty out `PENDING.md` on `main`. The next
prep run will close the open release PR.

**Manual trigger / testing:** the release workflow also supports
`workflow_dispatch` with a `dry-run` toggle (defaults to true). Use it to
validate credentials and build without submitting.

**Required GitHub Actions secrets** (set once at repo level):

Chrome Web Store:
- `CHROME_EXTENSION_ID`
- `CHROME_CLIENT_ID` — OAuth Desktop-app client (NOT Web app — Web clients use
  the deprecated OOB flow which Google penalizes with ~7-day token expiry)
- `CHROME_CLIENT_SECRET`
- `CHROME_REFRESH_TOKEN` — generated once via OAuth Playground, scope
  `https://www.googleapis.com/auth/chromewebstore`. Long-lived but can be
  invalidated by Google account password change, 6-month inactivity, or
  security events. Regenerate locally with `bun run submit:refresh-chrome-token`
  and update the secret if CI fails with an OAuth error.
- `CHROME_SKIP_SUBMIT_REVIEW` — optional safety guard. Leave unset for release
  automation; setting it to `true` makes CI fail instead of uploading a package
  without submitting it for review.

Firefox AMO:
- `FIREFOX_EXTENSION_ID`
- `FIREFOX_JWT_ISSUER` — from addons.mozilla.org → Developer Hub → Manage API Keys
- `FIREFOX_JWT_SECRET`

Microsoft Edge Add-ons:
- `EDGE_PRODUCT_ID` — Partner Center product ID GUID
- `EDGE_CLIENT_ID` — from Microsoft Edge → Publish API
- `EDGE_API_KEY` — from Microsoft Edge → Publish API
- `EDGE_CERTIFICATION_NOTES` — optional notes sent with the submission

App Store Connect:
- `APPLE_TEAM_ID` — Apple Developer team ID
- `APPLE_API_KEY_ID` — App Store Connect team API key ID
- `APPLE_API_ISSUER_ID` — issuer ID for the team API key
- `APPLE_API_PRIVATE_KEY` — full contents of the downloaded `.p8` private key

The App Store Connect key must support provisioning and app uploads. Before the
first release, manually create one App Store Connect record with the macOS
platform and bundle ID `online.wewere.app`. App Store Connect does not support
creating app records through its API. The macOS app is the minimal container
required to distribute the Safari extension. A future native iOS app and iOS
Safari extension can be added to this record as another platform.

The release workflow reads the current macOS version from App Store Connect.
It reuses an editable version or increments the minor version after the last
release. A version already in review blocks a new release before any store
submission. Xcode cloud signing creates the provisioning profile, archives the
macOS app, and uploads the build. The workflow then waits for Apple to process
the build, updates the App Store release notes from `CHANGELOG.md`, attaches the
build, and submits the version for App Review. Apple must approve the version
before it becomes public. The containing app uses `online.wewere.app`; its
embedded Safari extension uses `online.wewere.app.Extension`.

If the Safari upload succeeds but App Store review submission fails, inspect
the build and version in App Store Connect before retrying. Dispatch `Extension
Release` with Chrome, Edge, and Firefox skipped, Safari enabled, and
`review-safari-build` set to the existing build number. This attaches and
submits that build without uploading it again.

**Manual fallback:** The local `./release.sh` uses `.env.submit` instead of
GitHub secrets. It requires Xcode 26 and a manual `extension/package.json` bump
first. Set `APPLE_API_KEY_PATH` to the downloaded `.p8` file. Set
`BUILD_NUMBER` to a value greater than the previous macOS build. The local
script uses the same App Store Connect version selection and review submission
as CI. Use `--skip-safari` when Xcode or Apple credentials are not available.

## Website & experiments (`extension/website/`)

The `extension/website/` Vite app serves both the marketing/landing pages
(`index.html`, `privacy.html`) and the visualization experiments:

- `extension/website/install/` — `wewere.online/install`, the short URL for
  loading the extension unpacked on an installation machine before a store
  release. It serves `public/wwo-extension.zip`; rebuild that zip
  (`bun run build-extension && (cd extension/dist && zip -r ../website/public/wwo-extension.zip chrome-mv3)`)
  whenever the machines need a newer build, and drop both once the store
  version covers it.
- `extension/website/changelog/` — public extension release notes rendered
  from `extension/CHANGELOG.md`; supports Markdown images and
  `![video: Title](...)` media references.
- `extension/website/portrait/` — live cursor-trail portrait, fed by the
  worker's `/stream` WebSocket (no history/calendar surface)
- `extension/website/archive/` — historical cursor-trail portrait with
  calendar/day-picker, fed by `/events/recent`; includes the saved-config
  manager (`saved.html`)
- `extension/website/rabbithole/`, `conversations/`, `keypresses/`,
  `sounds/`, `components-preview/` — individual experiments
- `extension/website/social-playground/` — **the place to develop and test
  new on-page social features** (satchel/inventory, bottles, emote wheel, …)
  without installing the extension. It boots the REAL extension code on the
  site: a live `playhtml.init` (cursors on) → `initGlobalFeatures` (satchel +
  bottles) + `initEmotes` (emote wheel), all imported from `@extension/*`, so
  the playground stays in sync with what ships. When you add a new social
  feature, wire its `init*` into `social-playground.tsx`'s `bootSocial()` and
  document it in `social-playground/index.html` so it's testable here.
  Direct-render testers (e.g. `MessageBottle`, `SealingCeremony`) also live
  here for reliable, network-free screenshots. Runs via `bunx vite
  extension/website`, served at `/social-playground/`.

Shared visualization code lives at `extension/website/shared/` and is reached
via the `@movement` path alias from both `extension/website/src/**` and
`extension/src/**`. The worker base URL is configured through
`VITE_WORKER_URL` (see `extension/website/.env.example`); code reads it via
`extension/website/shared/config.ts`.

Deployed as the Cloudflare Pages project for `wewere.online`. Each experiment
serves at its top-level path, e.g. `wewere.online/portrait`.

## Where things live

A map, not a description. The code is the source of truth for how each piece
works; read it instead of trusting a summary here. Paths are relative to
`extension/`.

| Looking for | Start at |
| --- | --- |
| Service worker: messages, alarms, uploads, identity | `src/entrypoints/background.ts` |
| What runs on every page | `src/entrypoints/content.ts`, `src/entrypoints/content/` |
| Extension pages (popup, portrait, scraps, setup, stats, options, commute) | `src/entrypoints/<name>/` |
| Event capture | `src/collectors/` |
| Local event store, upload, restore | `src/storage/` (`EventBuffer.ts`, `LocalEventStore.ts`, `sync.ts`) |
| Trails overlay data | `src/storage/historyLoader.ts`, `src/storage/signedRead.ts` |
| Identity and participant ids | `src/storage/playerIdentity.ts`, `src/storage/participant.ts` |
| On-page social features (follow, chat, bottles, emotes, satchel) | `src/features/`, `src/custom-sites/` |
| Feature flags and access | `src/flags.ts`, `shared/featureCatalog.ts`, `src/features/featureAccess.ts` |
| Shared React UI | `src/components/` |
| Event and metadata types shared with the Worker | `../packages/extension-types/src/` |
| Worker routes | `worker/src/index.ts`, `worker/src/routes/` |
| Worker address used by the extension and the site | `website/shared/config.ts` (`WORKER_URL`) |
| Manifest and permissions | `wxt.config.ts` |

### Things the code will not tell you

- **A content script's `fetch` carries the page's Origin.** `/events/recent`
  refuses origins it does not know, so shared-event reads from a web page go
  through the background and are signed with the identity key. Each Worker
  route decides its own access; check the route before assuming.
- **Dev builds talk to the production Worker** unless `VITE_WORKER_URL` is set.
  Point them at `wrangler dev` with `VITE_WORKER_URL=http://localhost:8787`.
- **Email addresses are never linked to browsing data.** `/subscribe` accepts
  only `email + source`, never participant or session ids. Keep it that way.
- **PII redaction in keyboard events is always on**, at every legibility level.
- **Background code has no DOM.** Content scripts and pages talk to it with
  `browser.runtime.sendMessage`.
- **Wrangler config gotcha:** `bun run` scripts in `extension/worker/package.json` (`dev`, `deploy`, `tail`, `secret`, `secrets`) all pin `--config wrangler.toml`. Do NOT invoke bare `wrangler ...` from `extension/worker/` — wrangler walks up the filesystem and finds the partykit config in `partykit/wrangler.jsonc`, applying secrets/deploys to the wrong worker. Use the `bun run` wrappers.
- Worker secret names are listed in `worker/.dev.vars.example`.

## Configuration

### Installation mode

In extension Settings, press Cmd/Ctrl+Shift+8 to reveal **Installation mode**
under Identity. It is the single switch for everything a browsing machine in the
installation needs, and it persists across browser restarts. It starts off;
while enabled, its checkbox stays visible in Settings.

It turns on five things together:

1. **The cursor.** The participant's own colored cursor replaces the native one
   (`src/entrypoints/content/installationCursor.ts`). Color changes apply to
   open pages. Browser pages and embedded frame contents keep their native
   cursor. Open shadow roots receive cursor suppression when the pointer enters,
   including roots attached later. Closed roots retain their native cursor while
   the installation overlay hides — except the frame's own root, which is
   skipped by id.
2. **The frame** (`src/entrypoints/content/installationFrame.ts`). A hairline
   border in the participant's color, a pill reading "participating in we were
   online — browse to contribute to the portrait" (the wordmark links to the
   site), and an info icon opening a panel that explains the piece. Everything
   lives in a closed shadow root and is inert to pointer input except the panel,
   the icon, and the pill's link. The canvas draws the live
   trace over the participant's earlier traces on that domain, fetched once per
   page through `GET_RECENT_EVENTS`. The host carries `data-wwo-trace`,
   `data-wwo-previous`, and `data-wwo-sound` so its state is readable without
   opening the shadow root.
3. **The ink** (`src/entrypoints/content/installationTrace.ts`). The trace is
   drawn the way the screens draw it: `perfect-freehand` outlines filled at the
   screens' stroke width and opacities, and clicks ringing out with the screens'
   ripple geometry at the full `CLICK_DEFAULTS` radius (the live portrait's
   smaller one exists because thousands of clicks land in one frame). Strokes
   and click marks share one lifecycle — settle to a resting weight, hold, then
   depart — so a visit accumulates as a portrait rather than a comet tail, and
   shows where it stopped as well as where it went. Points live in **document
   space** — the same absolute placement the visualizations use
   (`x * vw + scrollX`) — so marks stay on the content they were made over when
   the page scrolls, and a scroll under a still cursor splits the stroke instead
   of drawing a slash.
4. **Live sound** (`src/entrypoints/content/installationSound.ts`). The same
   `@movement` `SoundEngine` the screens use, driven by the local cursor: one
   voice follows movement, clicks ring the bell. Browsers require a gesture
   before audio starts, so the engine is created on the first click or keypress.
   There is no switch in the frame — a visitor should not have to turn the piece
   on — but an operator can silence one machine by setting
   `INSTALLATION_SOUND_KEY` to false; unset means on, and an open page follows
   the change without a reload.
5. **Installation pace** (`INSTALLATION_PACE` in `src/features/installationMode.ts`).
   Cursor sampling drops from 250ms/15px to 80ms/4px and both EventBuffer hops
   shorten (store 1s → 200ms, upload 3s → 500ms), so marks reach the screens
   close to live. `CollectorManager` applies and reverts this through
   `watchInstallationMode`; ordinary browsing keeps the cheaper defaults.

This is a local machine setting, independent of feature entitlements and
collection modes. It does not start cursor presence connections. The frame's
earlier traces and the faster pace only produce marks when cursor collection is
itself on.

Nothing hosted is needed to explain the piece: the frame's "about this" panel is
the only introduction a visitor gets, and the installation office at
`/admin/installation/` carries the operator's setup note.

Build with `bun run build-extension`, then run
`node smoke-tests/installation-cursor.mjs` (cursor) and
`node smoke-tests/installation-frame.mjs` (frame, trace pixels, earlier traces,
sound, and pace) in isolated Chromium. Set `INSTALLATION_EVIDENCE_DIR` to save
screenshots, and `PLAYWRIGHT_CHROMIUM_PATH` when the Chromium build is not the
Playwright `chromium` channel.

## Testing

- **Framework:** Vitest with jsdom
- **Setup (`vitest.setup.ts`):** Mocks for window dimensions, devicePixelRatio, visualViewport, getComputedStyle, webextension-polyfill, IndexedDB, browser.storage
- **Test files:** CursorCollector, NavigationCollector, ViewportCollector, collectors integration
- **Test utils:** `src/__tests__/test-utils.ts`

### Real-browser feature verification requirement

Before merging any new extension feature, Codex must automate the complete feature flow in a real browser. Start from the real user entrypoint and assert the final user-visible or externally observable outcome. The automation may be a temporary verification harness or a committed test. The PR does not need to include the harness.

Use the real runtime boundaries the feature depends on:

- Load the built extension in a real browser when the feature uses the service worker, content scripts, extension pages, browser storage, permissions, or navigation.
- Run the built `extension/website` page when a hosted page participates in the feature.
- Run the real local Worker or a deployable preview when the feature depends on an API. Assert the request and response contract at that boundary.
- Exercise relevant lifecycle ordering, such as a cold start, cached page, reload, delayed content-script or service-worker readiness, reconnect, or upgrade from the currently released extension.
- Assert privacy and failure behavior when the feature crosses a trust boundary.

Unit and component tests still cover isolated logic. The generic extension smoke only proves that the extension shell starts, a content script responds, and the popup renders. Neither that smoke, mocked browser APIs, screenshots, nor an unstructured manual pass replaces automated verification of the complete feature flow.

The PR description and handoff must name the automation or harness, browser and build tested, runtime boundaries, lifecycle case, and result. If the feature cannot be tested reliably through real-browser automation, stop and tell Spencer before opening or merging the PR.

## Injecting UI into Host Pages

All extension-owned UI injected into third-party pages (toasts, overlays, modals) **must use Shadow DOM** to prevent style bleed in both directions. Host-page CSS cannot penetrate the shadow boundary; our styles cannot accidentally affect the host page.

### Helpers (`src/entrypoints/content/inject-ui.ts`)

Two helpers cover all cases:

**`injectShadow(options)`** — raw HTML injection. Creates the shadow host, injects CSS and fonts, appends to `document.body`. Returns `{ host, shadow }` — build your DOM inside `shadow`. Caller removes `host` when done.

```ts
const { host, shadow } = injectShadow({
  hostStyle: 'position:fixed;bottom:20px;left:20px;z-index:2147483647;',
  css: MY_CSS_STRING,
  fontUrl: 'https://fonts.googleapis.com/...',
});
const el = document.createElement('div');
shadow.appendChild(el);
// later: host.remove()
```

**`injectShadowReact(component, props, options)`** — React injection. Delegates to `injectShadow`, then mounts a React component via `createRoot`. Returns `{ render, destroy }`.

```ts
const ui = injectShadowReact(MyComponent, { foo: 'bar' }, {
  hostId: 'my-component-root',
  fontUrl: 'https://fonts.googleapis.com/...',
});
// re-render with new props:
ui.render({ foo: 'baz' });
// remove from page:
ui.destroy();
```

### Google Fonts

`@import` and `<link>` in `document.head` do not cross the shadow boundary. Inject font links **inside the shadow root**:

```ts
const fontLink = document.createElement('link');
fontLink.rel = 'stylesheet';
fontLink.href = 'https://fonts.googleapis.com/...';
shadow.appendChild(fontLink);
```

### React inside Shadow DOM

Mount `createRoot()` onto a plain `<div>` appended inside the shadow root — React doesn't need to know about the shadow boundary:

```ts
const reactContainer = document.createElement('div');
shadow.appendChild(reactContainer);
createRoot(reactContainer).render(<MyComponent />);
```

React event delegation (synthetic events) works fine in closed shadow roots in React 18+.

### CSS for injected components

Keep each component's CSS as a `const` string in a companion file (e.g. `content/milestone-toast-styles.ts`). Do **not** rely on `content/style.css` or the manifest `css` array for injected UI — that stylesheet is reserved for styles that must affect the host page directly (e.g. element picker outlines).

### What lives in `content/style.css`

Only styles that must reach the host page's own elements — currently just `.playhtml-extension-element-picker`. Everything else uses Shadow DOM.
