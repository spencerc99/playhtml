---
"playhtml": patch
"@playhtml/common": patch
---

Elements with `data-source` that are added late now sync, follow their source's read-only setting, and no longer break the page when the value is badly written.
