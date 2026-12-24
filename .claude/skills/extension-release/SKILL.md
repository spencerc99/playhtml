---
name: extension-release
description: How the "we were online" extension release bot works - release-prep workflow, version bumps, skipping a release, manual triggers, required GitHub Actions secrets, and the local release.sh fallback. Use when cutting, debugging, or changing an extension release.
---

# Extension release mechanics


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
required to distribute the Safari extension. The iOS app ships
separately to TestFlight through the `iOS TestFlight` workflow
(`.github/workflows/ios-testflight.yml`).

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
