---
"playhtml": patch
---

playhtml no longer registers an `unload` listener, so Chrome stops logging "Permissions policy violation: unload is not allowed in this document" on every page. Pages can also be restored from the back/forward cache, and they reconnect and sync when they come back.
