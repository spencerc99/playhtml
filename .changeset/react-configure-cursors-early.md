---
"@playhtml/react": patch
---

`configureCursors` from `usePlayContext()` now works when called before cursors finish loading, such as from a `useEffect` on mount. The options are saved and applied once cursors load, and again whenever the page moves to another room. `configureCursors` also keeps the same identity across renders, so it is safe to list in effect dependencies.
