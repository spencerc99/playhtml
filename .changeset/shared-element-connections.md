---
"playhtml": patch
"@playhtml/common": patch
---

Fixes for shared elements. One badly written `data-source` no longer stops playhtml on the whole page: that element is skipped and the console names the value. Elements with `data-source` that are added while connecting, or after moving to another page, now sync. Consumers learn that their source is `shared="read-only"` again after every reconnect and page change, and a read-only source can still be changed on its own page.
