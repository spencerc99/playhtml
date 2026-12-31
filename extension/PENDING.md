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
- Pages keep collecting your trails after you go back to them, download a file, or click an email link.
- The paper texture behind the trails shows in Firefox again.
- On Wikipedia, people who have gone to another page no longer stay in the count of who is here.
- The people count and chat on Wikipedia no longer disappear after you click an email link.
- A new cursor color now shows right away on Wikipedia articles you already have open.
- Wikipedia chat no longer loses messages when you send two quickly or your connection drops for a moment.
- Wikipedia chat keeps what you were typing when you minimize it, and works with Japanese, Chinese, and Korean keyboards.
- A picture you come across at several sizes on one site, like a Google Images thumbnail and its original, now shows as one scrap.
- Drag across scraps in the packed view to select several at once and delete them, like in the archive.
- Wikipedia chat messages now pop up even when the person who sent them has been still for a while or just arrived. If their cursor isn't showing, the message appears above the people count with their name.
- The people count, chat, and following on Wikipedia keep working when the rest of a page's shared data can't load, and no longer take a while to show up on your first visit.
- More automatic exclusions of sensitive text input for text collecting
- Bug fixes and performance
