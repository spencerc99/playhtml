---
name: building-playhtml-elements
description: Use when building, creating, or implementing a playhtml element or component, whether in vanilla HTML or React. Triggers include requests to make interactive, collaborative, real-time, or multiplayer HTML elements.
---

# Building playhtml Elements

playhtml makes HTML elements collaborative and real-time via Yjs CRDTs.

## The Person's Idea Drives the Build

playhtml is for people making their own internet playgrounds. The experience is theirs to design; your job is to make their idea work, not to fill in the idea for them.

- **Build only what was asked.** Do not add mechanics, rules, sounds, music, animations, motion, scoring, timers, themes, or extra features the person did not describe. A "musical chairs with cursors" request does not authorize you to pick the music, make cursors circle, or invent the elimination rules.
- **Ask before building.** If the request leaves anything open, ask about it first. See "Before Building: One Round of Questions" below.
- **Fit the page, with a lighter touch than usual.** On a page with its own style, match its character: reuse its colors, fonts, borders, illustrations, and level of playfulness, so the new element looks like it was always there. A colorful, hand-made page should get colorful, hand-made-feeling pieces, not a single-color placeholder. On a blank page, keep the styling modest and let the interaction be the interesting part. In both cases, lean a bit more restrained than you normally would: the look is the person's call, so leave room for them to make it theirs. If the request doesn't say how it should look or feel, include that in your questions.
- **Offer ideas, don't ship them.** If you see a good addition, mention it in one line after the working version. The person decides.

If the person says to surprise them or to use your judgment, you may make those choices, and say which ones you made.

## Before Building: One Round of Questions

Before writing code, check the request against the list below. Collect everything it leaves open and ask it all in **one message**, then wait for answers. Don't ask one question at a time, and don't ask about anything the request or the existing page already answers.

Make the questions easy to answer:

- Group them under the headings below and number them, so the person can reply "1: a, 3: b".
- Keep each one short and concrete. Offer 2–3 options when that helps.
- Ask about design as seriously as about code. How it looks and feels is the person's call, not a detail to fill in.

**The interaction**

1. What do people do, and what happens in response? How does it start and end?
2. When someone acts, what do others see? Live only (cursors, presence), traces left for later visitors, or both?
3. What happens when only one person is on the page?

**The look**

4. Should it match the page's existing style or have its own? Any mood, colors, or references?
5. Where does it sit on the page, and how big is it? Should anything move or animate?

**The data** (these decide which API and data type to use; getting them wrong means a rewrite)

6. Should it survive a page refresh? (`defaultData` = yes, presence = no)
7. Does everyone see the same state, or does each person have their own?
8. Vanilla HTML or React?

If nothing is open, skip the questions. For anything bigger than a single element, still restate the plan in a few plain sentences and get a yes before writing code.

## Data Types

| Type | Persists? | Syncs? | Use for |
|------|-----------|--------|---------|
| `defaultData` | Yes | Yes | Positions, counts, messages, toggles |
| presence: `defaultPresence` (element) / `playhtml.people.setMyPresence` (page) | No | Yes | Per-person typing, ready, hover, or selection state |
| `dispatchPlayEvent` | No | One-shot | Confetti, notifications |
| `localStorage` | Yes | No | Per-user flags ("has reacted") |

People: every person is a `Person` (`{ pid, name, color, isMe, presence }`). `playhtml.people.everyone` is everyone on the page including you (filter `!person.isMe` for others); `playhtml.people.me` is you (assign `me.name` / `me.color` to save and show them). Key per-person data by `pid`. Page presence: `playhtml.people.setMyPresence(key, value)` sets one key (`null` clears it), `playhtml.people.onChange(keys?, cb)` fires now and on changes (skips cursor moves unless `"cursor"` is in keys). Cursors are at `person.presence.cursor`. `playhtml.people` is available after `playhtml.ready`. Rooms: `playhtml.createPresenceRoom(name).people`, same API. React: `usePeople(keys?)` → `{ everyone, me, setMyPresence }`, also on `usePlayContext().people`. Elements use the same names: `defaultPresence`, and `everyone` / `me` / `setMyPresence(value | mutator)` in callbacks and on handles (`handle.onEveryoneChange(keys?, cb)`). Deprecated but working: `playhtml.users`, `User`, `playhtml.presence`, `useUsers`, `usePresence`, `useCursorPresences`, `usePlayerIdentity`, element `live`/`users`/`setLive`.

## Critical Rules

- Every element MUST have a unique `id` attribute — without it, sync silently fails
- Vanilla HTML: `import { playhtml } from "https://cdn.jsdelivr.net/npm/playhtml"` only works inside `<script type="module">`, never a plain `<script>`
- Vanilla HTML: Put custom-element behavior in `playhtml.register(elementOrId, initializer)`
- React: Wrap app in `<PlayProvider>`

## Quick Reference — Vanilla HTML (can-play)

Put the script at the end of `<body>`, and give the tag `type="module"`. A plain
`<script>` throws "Cannot use import statement outside a module" and nothing
syncs.

```html
<div id="myElement"></div>

<script type="module">
import { playhtml } from "https://cdn.jsdelivr.net/npm/playhtml";

const el = document.getElementById("myElement");
playhtml.register(el, {
  defaultData: { count: 0 },                           // REQUIRED
  defaultPresence: { ready: false },                   // optional, per-person, not saved
  update: ({ element, data, everyone, me }) => { ... },  // REQUIRED
  onClick: (e, { data, setData }) => { ... },
  onDrag: (e, { data, setData, localData, setLocalData }) => { ... },
  onDragStart: (e, { setLocalData }) => { ... },
  onMount: ({ getData, setData, getElement }) => { ... },
  resetShortcut: "shiftKey", // "shiftKey"|"ctrlKey"|"altKey"|"metaKey"
});

playhtml.init();
</script>
```

Every other vanilla snippet in this guide that uses `playhtml` goes inside the
same `<script type="module">` block.

Pass an element when you already have the DOM node, or pass its id before it
exists. `register` works before or after `init()`. Use
`setupPlayElement(element)` after inserting a dynamic built-in or defined
capability. Registered custom elements bind automatically.

## Quick Reference — React (withSharedState)

```tsx
import { PlayProvider, withSharedState, usePlayContext } from "@playhtml/react";

const Counter = withSharedState(
  { defaultData: { count: 0 } },
  ({ data, setData, ref }) => (
    <button
      ref={ref}
      onClick={() => {
        setData((draft) => {
          draft.count += 1;
        });
      }}
    >
      {data.count}
    </button>
  )
);

// Component receives: data, setData, everyone, me, setMyPresence, ref (pass defaultPresence for presence)
// For events: usePlayContext() → { dispatchPlayEvent, registerPlayEventListener }
// For people and cursors: usePeople() or usePlayContext().people → { everyone, me, setMyPresence }
```

## setData — Two Forms

```javascript
// Mutator form: edit the current shared draft.
// Use this for increments, arrays, nested fields, and keyed collections.
setData((draft) => { draft.count += 1; });
setData((draft) => { draft.items.push(newItem); });
setData((draft) => { draft.settings.theme = "dark"; });
setData((draft) => { draft.byUser[userId] = value; });

// Replacement form: replaces ALL data.
// Use only when intentionally replacing the whole stored value.
setData({ on: true });
setData({ x: e.clientX, y: e.clientY });
```

Avoid replacement writes that rebuild from rendered data:

```javascript
// Bad for counters: can overwrite newer synced counts.
setData({ count: data.count + 1 });

// Bad for appends: concurrent appends compete over one replacement.
setData({ messages: [...data.messages, message] });
```

For bounded lists, push and cap in the same mutator:

```javascript
setData((draft) => {
  draft.messages.push(message);
  if (draft.messages.length > 100) {
    draft.messages.splice(0, draft.messages.length - 100);
  }
});
```

## NEVER write shared data from code that re-runs when that data changes

The most dangerous bug in playhtml. A React effect (or `update`) that **both reads shared data and writes it** loops forever: the write changes the data → the dependency re-fires → it writes again. Because the data is a CRDT, concurrent writes from multiple readers **append rather than overwrite**, so the loop never converges to a value a guard can catch. This passes local testing and only blows up once several readers connect, when the room's data grows without bound until the page stops loading.

```tsx
// DANGER — infinite write loop
useEffect(() => {
  setData({ entries: [...data.entries, me] }); // writes entries…
}, [data.entries]);                            // …re-runs because entries changed
```

Strongest fix — **model unique collections as a keyed map and upsert in place with the mutator form.** A keyed write is idempotent (same id overwrites, never appends) and merge-safe (maps are last-write-wins per key), so even if the effect loops it cannot grow the doc:

```tsx
// entries is keyed by id, not an array
const ref = useRef(data.entries); ref.current = data.entries;
useEffect(() => {
  if (ref.current[me.pid]?.name === me.name) return;      // already correct
  setData((draft) => { draft.entries[me.pid] = { name: me.name }; }); // keyed, idempotent, merge-safe
}, [me.pid, me.name]); // local identity only — NOT data.entries
```

Two reinforcing rules: (1) prefer keyed-map + mutator upsert over array + replacement rewrite; (2) read the data through a ref so the effect depends on local identity, not the shared collection. If you truly need an array, you must both read via ref AND dedupe-by-id into a Map before writing — but a keyed map is almost always the right shape.

Rule of thumb: **write shared data from explicit user events, not from reactive callbacks.** If you must write from a callback, prove it converges. Full explanation: https://playhtml.fun/docs/advanced/data-best-practices/#7-never-write-shared-data-from-code-that-re-runs-when-that-data-changes

## Changing the SHAPE of already-live persisted data → migrate or clear (and flag it)

`defaultData` only seeds **brand-new** elements. A room that already has persisted data loads it **as-is** — so if you change the data's shape (array→map, rename a field, add a required field) for something already deployed, existing rooms hydrate the OLD shape into your NEW code. That mismatch crashes the page: e.g. a keyed write `data.entries[pid] = …` against a room whose `entries` is still a legacy `Y.Array` throws and blanks the page; reads of a field that doesn't exist yet are `undefined` and throw.

**If you are changing the shape of data that is already live, STOP and flag it to the user, then pick one (in order of preference):**
1. **Write to a NEW field name**, abandon the old one. No migration, writes are always clean. (Best.)
2. **Handle both shapes defensively** at read AND write — null-safe reads, initialize-if-absent, in-place migrate. Fragile; test against real legacy data.
3. **Reset the element's existing data** (for example with its `resetShortcut`), accepting that saved state is lost.

Only applies to **already-live / persisted** data — brand-new features have no old data. Testing against a fresh room will NOT catch this: verify a shape change by loading the real page against a room that still holds the old shape.

## Built-in Capabilities

Use instead of `can-play` when they fit: `can-move`, `can-toggle`, `can-spin`, `can-grow`, `can-duplicate`, `can-hover`, `can-mirror`. See https://playhtml.fun/docs/capabilities/ for each one.

## Cursors (optional)

```javascript
playhtml.init({ cursors: { enabled: true, room: "page" } }); // "page"|"domain"|"section"
await playhtml.ready;
playhtml.people.everyone.length; // people here (window.cursors still works but is legacy)
playhtml.people.onChange("cursor", (everyone) => { /* person.presence.cursor */ });
```

See https://playhtml.fun/docs/advanced/cursors/ for full API.

## Common Mistakes

1. **Direct element-property setup** (vanilla): Use `playhtml.register(elementOrId, initializer)` so setup does not depend on assigning callbacks to a DOM node before initialization.
2. **Missing `id`**: No id = no sync. Silent failure.
3. **Wrong data type**: presence for persistent data (it disappears on disconnect) or `defaultData` for ephemeral user state (it leaves stale data). Refer to the Data Types table.
4. **Bad array mutations**: In mutator form, the draft is a Yjs CRDT proxy. Use `push()`/`splice()` only — `shift()`, `pop()`, and `items[i] = x` throw at runtime. Use `splice(0, 1)`, `splice(-1, 1)`, and `splice(i, 1, x)` instead. `splice` also throws (`Length exceeded!`) when it removes from an empty array or past the end, so check first: `if (draft.items.length) draft.items.splice(-1, 1)`.
5. **Replacement form loses fields**: `setData({ x: 5 })` erases `y`. Use replacement only for whole-value writes, or use mutator form for field-level changes.
6. **Deep nesting**: CRDTs work best with flat data. Avoid deeply nested objects.
7. **High-frequency updates**: Don't `setData` on every mousemove. Debounce, or use `setLocalData`/presence (rate limited to ~20 writes/s; use cursors for pointer position).
   - **Worst case — self-triggering write loop**: a callback that writes shared data AND re-runs when that data changes. See the "NEVER write shared data…" section above. Treat it as a hard rule.
8. **Computed values in state**: Don't store what you can calculate. Compute in `update`/render.
9. **Missing PlayProvider** (React): without it, `withSharedState` logs a "No PlayProvider found" console error and the element won't work correctly. Wrap the app in `<PlayProvider>`, or pass `{ standalone: true }` as the third argument for a one-off component outside the provider tree (e.g. an Astro island).

## When You Need More Detail

If this guide doesn't cover what you need, look in this order:

1. **Reference docs** (exact options, arguments, return values):
   - [Element initializer API](https://playhtml.fun/docs/reference/element-api/): everything `register` / `can-play` accepts
   - [Registration API](https://playhtml.fun/docs/reference/view-api/): `playhtml.register` and handles
   - [`playhtml.init()` options](https://playhtml.fun/docs/reference/init-options/)
   - [playhtml client](https://playhtml.fun/docs/reference/playhtml-client/): everything on the `playhtml` object
   - [People & presence](https://playhtml.fun/docs/reference/presence/)
   - [React API](https://playhtml.fun/docs/reference/react-api/)
   - [Capabilities](https://playhtml.fun/docs/reference/capabilities/)
2. **Guides**: [getting started](https://playhtml.fun/docs/), [built-in elements](https://playhtml.fun/docs/capabilities/), [custom elements](https://playhtml.fun/docs/custom-elements/), [core concepts](https://playhtml.fun/docs/concepts/), [data best practices](https://playhtml.fun/docs/advanced/data-best-practices/), [page-level data](https://playhtml.fun/docs/data/page-data/), [events](https://playhtml.fun/docs/data/events/), [examples](https://playhtml.fun/docs/examples/).
3. **Installed types**: if the package is in `node_modules`, read `node_modules/playhtml/dist/main.d.ts` or `node_modules/@playhtml/react/dist/main.d.ts`. They list every export with comments.

Don't read the `.js` files in `dist/`. They are minified bundles: large, hard to read, and they don't say what's public API.
