---
"playhtml": patch
---

In development mode, an element with a non-empty `data-source` and no `id` no longer logs the "no id, so its data is saved under a hash of its HTML" warning. It reads and writes the source element's data, so its own markup never keys anything.
