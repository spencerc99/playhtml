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

- Following someone on Wikipedia now scrolls all the way to where they are, keeps up with them when they click ahead, search, go back, or open an article in a new tab, and no longer drops them while their page is loading. Pressing F next to someone now works every time.
- The new tab history page, popup, settings, portrait, scraps, and collage studio now have a dark mode. It follows your system setting, or you can choose light or dark in settings
- What you type into password, card, and one-time code boxes, and boxes for API keys and other secrets, is never recorded, even if the page shows it as plain text.
- Anything collected as "local" or "just me" now stays on your device if you later turn on sharing.
- The history page and portrait count screen time correctly when you switch tabs or use two windows. They used to miss a large part of it.
- Collecting keeps going after you download a file, click an email link, or use the back button.
- Updating from an old version now finishes even if you have a very long history.
- Deleting a scrap or a site's data also removes its saved pictures, and deleted scraps no longer come back.
- Collage links are kept if you leave the studio while a collage is being shared, and the same collage open in two tabs no longer overwrites itself.
- Setup finishes even when the network does not respond.
- Collages you share no longer include the private part of the addresses your scraps came from. A few source links may open a more general page.
