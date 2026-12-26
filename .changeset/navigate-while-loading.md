---
"playhtml": patch
---

Fix navigation while playhtml is loading. A page that changed its URL before the first sync stayed connected to the old room; it now moves to the new one. Elements without an `id` no longer reset the next room's saved state when someone navigates twice in quick succession. Navigating away from a room that never finishes loading no longer waits for it. Navigation is also detected in WebKit builds whose Navigation API does not report `pushState`. Calling `init()` after putting `playhtml` on `window` yourself no longer hangs.
