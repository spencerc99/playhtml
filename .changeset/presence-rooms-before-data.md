---
"playhtml": patch
---

`playhtml.createPresenceRoom()` now works as soon as `playhtml.people` does. It used to throw until the page's saved data had loaded, so a page whose data was slow or failed to load could not show who was in its other rooms.
