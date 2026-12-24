---
"@playhtml/react": patch
---

Fixes several cases where a React element stopped syncing or lost state:

- An element keeps working when another component mounts with its id (a new `key`, or an inline version swapped for a modal), when a list keyed by index is reordered or shortened, and when a component returns a different root tag as its data changes. Before, it showed default data and ignored updates until something re-rendered it.
- Typing in the middle of a text field whose value comes from `data` or `usePageData` no longer moves the caret to the end.
- `toggled` stays on when the child's `className` changes.
- A `ref` on the child of `CanMoveElement`, `withSharedState`, and the other components is filled instead of dropped.
- `CanDuplicateElement` shows its trigger when the template mounts later.
- `usePageData` no longer throws when a page mounts while its room is still loading (Next.js client-side navigation).
- The missing `id` warning shows once per element instead of on every render, and no longer shows for an element with a `selector-id`.
