# Unreleased

<!--
Add a bullet here in any PR that touches extension/**. The release-prep workflow
watches this file: when there are bullets, it opens (or updates) a release PR
that bumps the version, moves these bullets into CHANGELOG.md, and clears this
file back to just the header. Merge that PR to ship.

Format suggestion: "- short user-facing description (#PR)"

For a feature still in beta, name it from extension/shared/featureCatalog.ts:
"- Beta [COMMUTE]: short user-facing description". Release prep writes "Beta:"
while the feature is in beta and drops the label once it is released.

For public release-note media, add finished files under
extension/website/public/changelog/media/ and reference them here:

![Screenshot title](/changelog/media/file.png)
![video: Demo title](/changelog/media/file.mp4)
-->

- Trails on pages and sites you have visited a lot now open right away instead of sitting on "loading..." for minutes. The first time after updating, the extension spends a few minutes in the background getting your history ready.
- Cursor trails on a page now play smoothly in Safari instead of stuttering.
- Group your scraps by site (each visit, in the order you browsed) or by day, in both the archive and the packed view, and see how many times you came across each button, heading and icon.
- In Safari, exporting a collage picture now saves both the front and the back, and dragging a piece no longer highlights the others.
- Cursor trails on a page now keep earlier trails on screen, faded underneath the newest ones, and quick movements draw in smoothly instead of flashing on and off.
- Scraps now only save buttons that look like buttons, and keep their icons on the side they were on.
- Save the drifting scraps on the scraps page as a picture. Shuffle and save are now icons in the controls, and stay at hand when the controls are hidden.
- A new packed view lays every scrap side by side at its own size, newest first, and scrolls back through your history.
- Collage studio behavior nits. You can now rotate each item individually when rotating within a group by holding down `Alt`.
- In Firefox, the history page is now your actual new tab, so the address bar starts empty and ready to type. Switch it back anytime in Firefox Settings → Home → New tabs.
- Moving to a new browser? Import your exported data right at the start of setup, and pick up as the same you. Your sharing choices come along too, so there's nothing else to set up.
- Importing into a browser you already use now asks whether to keep being you or replace your identity with the imported one, and keeps you unless you say otherwise.
- Imported history stays on your device. Before, a browser with sharing on would also upload imported history you had kept private.
