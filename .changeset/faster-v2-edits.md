---
"playhtml": patch
"@playhtml/common": patch
---

Make edits to large elements faster on the opt-in `v2` protocol. An edit now copies only the part of the element it changes instead of the whole element. `@playhtml/common` also exports `cloneJson`, a fast copy for plain JSON data.

Edits on the `v2` protocol also use far fewer network bytes. Each edit is sent as a short positional list instead of an object with field names, every field one `setData` call changes travels in one message, and the server no longer sends your own edit back to you in full. Rapid edits such as a drag are now sent at most 20 times a second, the same pace as the default protocol, with each message carrying the latest value. Rapid `+=` edits to one number are added together before they are sent.
