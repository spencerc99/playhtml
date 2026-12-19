---
"playhtml": patch
"@playhtml/common": patch
---

Make edits to large elements faster on the opt-in `v2` protocol. An edit now copies only the part of the element it changes instead of the whole element. `@playhtml/common` also exports `cloneJson`, a fast copy for plain JSON data.

Edits on the `v2` protocol also use about a quarter of the network bytes they did: each edit is sent as a short positional list instead of an object with field names.
