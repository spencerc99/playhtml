---
"playhtml": patch
"@playhtml/common": patch
---

Fixes for elements people use together:

- You can type in fields inside a draggable element, and tap links, buttons and toggles inside one on a phone. Letting go after a drag no longer also clicks, only the main mouse button drags, and two fingers can drag two elements.
- A page can have several `can-duplicate` buttons that place clones next to their template. Before, only the first one worked. Clones come back when the button is removed and added again, and clearing them clears them for everyone.
- `localData` is no longer shared between elements that use the same `define`d capability.
- `can-hover` and `can-mirror` stay lit while someone else is still hovering, and don't get stuck on.
- `can-mirror` no longer loses fields that are filled in quickly, breaks on file inputs, or mixes up children with ids when one is removed.
- Data written in `onMount` shows up right away, `can-grow` stops at 0.5, `can-move` slides sideways when part of the element is off screen, and a draggable form keeps its own `reset()`.
