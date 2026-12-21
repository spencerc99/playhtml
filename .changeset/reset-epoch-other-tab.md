---
"playhtml": patch
---

Fix a tab that missed a room reset reconnecting with the reset marker another tab saved. With two tabs open on the same page, the second tab could push the room's old history back in after a cleanup, which undid the cleanup and made the room big again.
