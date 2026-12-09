---
"playhtml": patch
---

playhtml no longer registers an `unload` listener, so Chrome stops logging "Permissions policy violation: unload is not allowed in this document" on every page. Leaving the page is now handled on `pagehide`.
