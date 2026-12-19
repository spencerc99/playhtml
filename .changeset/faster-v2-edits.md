---
"playhtml": patch
"@playhtml/common": patch
---

Make edits to large elements faster on the opt-in `v2` protocol. An edit now copies only the part of the element it changes instead of the whole element. `@playhtml/common` also exports `cloneJson`, a fast copy for plain JSON data.
