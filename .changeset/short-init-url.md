---
"playhtml": patch
---

Adds a short drop-in script URL: `<script type="module" src="https://cdn.jsdelivr.net/npm/playhtml/init.js"></script>` (or the same path on unpkg) loads playhtml and calls `init()` with no options. It loads the single-file browser build, so it keeps working at a version-less URL across releases. Bundlers that import `playhtml/init.js` get the same behavior through the regular build. The longer `dist/init.es.js` path still works.
