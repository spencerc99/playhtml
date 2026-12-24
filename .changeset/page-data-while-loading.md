---
"playhtml": patch
---

Fix page data being lost when a site navigates between rooms. Calling `setData` on a `createPageData` handle while the next room was still loading could replace everything saved in that room's page data; the write now waits until the room has loaded. `onUpdate` also now fires with the default when the new room has nothing saved for that channel, and when someone else saves it there first.
