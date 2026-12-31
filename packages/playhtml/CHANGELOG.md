# Change Log

## 2.17.2

### Patch Changes

- 6deee18: People who follow a link to another page now leave right away. Browsers can keep the page they left in memory for the Back button, and until now that page stayed connected, so everyone else kept seeing them in the list of people. Going back reconnects them.
- 3058bc1: A `can-mirror` element now leaves the contents of a nested `can-mirror` to that nested element. The outer element no longer re-sends nested changes (typing inside a nested card synced twice before) or puts an outdated copy of the nested contents back for a moment when it updates, which made outer updates on a board of 50 mirrored cards about twice as fast.
- 6deee18: An `opacity` returned from `getCursorStyle` now stays applied. It was reset to `1` whenever a cursor moved.
- b10534a: Load rooms faster on a first visit. The server now sends the room's data as part of connecting, instead of waiting for the page to ask for it.
- 840f853: Edits made right before leaving a page are no longer lost in Firefox, `dispatchPlayEvent` no longer throws while reconnecting, and `onError` now runs when playhtml cannot connect.
- 840f853: Navigating while a page is still loading now always moves to the new room and no longer resets its saved state.
- 840f853: Calling `setData` on page data while the next room is loading no longer replaces what is saved there.
- d1b33a0: playhtml no longer registers an `unload` listener, so Chrome stops logging "Permissions policy violation: unload is not allowed in this document" on every page. Pages can also be restored from the back/forward cache, and they reconnect and sync when they come back.
- aaf6649: Fix names and colors across tabs, people missing because of a slow clock, cursor placement, and unsafe cursor colors.
- b9084dd: `playhtml.createPresenceRoom()` now works as soon as `playhtml.people` does. It used to throw until the page's saved data had loaded, so a page whose data was slow or failed to load could not show who was in its other rooms.
- 09b6d90: `playhtml` and `@playhtml/react` can be imported and rendered on a server again, so Next.js apps build.
- aaf6649: Elements with `data-source` that are added late now sync, follow their source's read-only setting, and no longer break the page when the value is badly written.
- 16cd238: Fix fields, links, and buttons inside draggable elements, several `can-duplicate` buttons on one page, and lost or mixed-up `can-mirror` content.
- 44f2e36: Adds a short drop-in script URL: `<script type="module" src="https://cdn.jsdelivr.net/npm/playhtml/init.js"></script>` (or the same path on unpkg) loads playhtml and calls `init()` with no options. It loads the single-file browser build, so it keeps working at a version-less URL across releases. Bundlers that import `playhtml/init.js` get the same behavior through the regular build. The longer `dist/init.es.js` path still works.
- Updated dependencies [3058bc1]
- Updated dependencies [aaf6649]
- Updated dependencies [aaf6649]
- Updated dependencies [16cd238]
  - @playhtml/common@0.12.1

## 2.17.1

### Patch Changes

- f67d15d: In development mode, an element with a non-empty `data-source` and no `id` no longer logs an incorrect warning about a missing ID because it grabs its data from another page.
- 87ae243: Speed up local and remote updates to shared objects and skip building page data snapshots when no one is subscribed.
- 87ae243: Reduce the work needed to show and hide remote cursors as you move the pointer in rooms with many people.
- 895542c: Fix a tab that missed a room reset reconnecting with the reset marker another tab saved. With two tabs open on the same page, the second tab could push the room's old history back in after a cleanup, which undid the cleanup and made the room big again.
- b9f450a: An element with no `id` or `selector-id` used to get different IDs depending on load time and tag type; it now gets one stable hashed id.

## 2.17.0

### Minor Changes

- aaba74d: Removed the `debounceMs` element option and `setDataDebounced`, which never had any effect; delete them from your code if TypeScript flags them.

### Patch Changes

- cc47b96: `can-mirror` elements now share presence only while someone is hovering or focusing them, instead of publishing an idle `{ hover: false, focus: false }` for every element on load. Pages with hundreds of mirrored elements no longer hit the element presence limit, so hover and focus sync on every element again, and the "Element awareness exceeded 8 shards" console error is logged once instead of on every hover.
- 433b275: Each playhtml element's random `--jiggle-delay` animation offset is now a valid value, so the staggered jiggle actually applies in browsers. `can-mirror` treats it as local to each visitor: it isn't shared or saved, and applying someone else's styles keeps your own offset.
- 0158f72: `can-mirror` sends and computes much less. Typing in an input inside a mirrored element now syncs only that input's value, instead of re-sending the whole element on every keystroke (about 38KB per key with 200 siblings, now a few dozen bytes). Adding or removing a child syncs only the children that changed, instead of the whole list, and adding many children at once no longer freezes the page (200 appends went from about 1s to about 40ms).
- 597445b: When a `can-mirror` element contains other playhtml elements, updates to the outer element no longer rebuild every inner element's handler. Inner elements that are still bound just re-apply their own shared data, which cuts the work done on each update of the outer element by about a third on a page with 200 nested elements.
- ca14850: Cursor and cursor chat fixes: typing in a page's own fields no longer opens cursor chat, chat shows `<` and `&` as typed, cursors no longer flicker on scrolled pages or ignore a zone's own cursor styles, and teardown removes the `window.cursors` it installed and restores the page cursor.
- 9c31f89: playhtml now ships a single-file browser build (`dist/playhtml.browser.js`) and points the package's `jsdelivr` and `unpkg` fields at it, so `import { playhtml } from "https://cdn.jsdelivr.net/npm/playhtml/dist/playhtml.es.js"` works directly in a `<script type="module">`. The default stylesheet also loads from jsDelivr instead of unpkg. Bundlers and npm installs keep using the existing code-split build.
- 1879b6e: When someone changes their color, everyone else now sees their cursor redrawn in the new color right away.
- a8fb827: Fix a room reset (an admin hard reset or compaction) getting undone right away. When the server reset a room, the old connection could reconnect on its own with the page's pre-reset copy of the room before playhtml swapped in a fresh one, which merged all the deleted history back into the room and stopped it from saving. playhtml now drops the old connection before it records the new reset.
- 1ee1b8b: Setup and dev tools fixes: playhtml starts when `localStorage` is blocked, a built-in capability given its own update callback now sets up (which fixes `<CanHoverElement>` in `@playhtml/react`), dev mode cleans up on teardown, and `listSharedElements()` reports `shared="ro"` as read-only.
- 10044b9: In `developmentMode`, playhtml now warns once for each element that has no `id` or `selector-id`. Those elements get an id from a hash of their HTML, so any change to their markup loses their saved data, and the warning names the element so you can add an `id`. playhtml also does less work per update: reading shared element and page data no longer throws and catches an error internally on every remote change, and each cursor frame now checks only the people it came from for expired presence, leaving everyone else to the once-a-second check.
- aaba74d: Teardown and listener fixes: `deleteElementData` and `resetPlayHTML()` now fully tear down elements and play event listeners, `element.reset()` restores the default data, `can-mirror` and `can-hover` remove their listeners, `can-grow` shows the not-allowed cursor at its maximum size, and a throwing listener no longer stops the others.
- Updated dependencies [cc47b96]
- Updated dependencies [433b275]
- Updated dependencies [0158f72]
- Updated dependencies [aaba74d]
- Updated dependencies [1ee1b8b]
- Updated dependencies [aaba74d]
  - @playhtml/common@0.12.0

## 2.16.0

### Minor Changes

- e82fb56: `playhtml.isLoading` and `playhtml.ready` now follow room switches. When client-side navigation moves to a different room (or the server resets the room), `isLoading` turns `true` and `ready` becomes a new promise until the new room has synced, instead of reporting the old room as ready while the new one is still loading. playhtml also dispatches a `playhtml:loading-change` event on `document` whenever `isLoading` flips. In React, `usePlayContext().isLoading` follows the same switch.

  This also fixes loading styles that never applied: `loading-behavior="hidden"`, `loading-behavior="animate"` on custom elements, and `loading-style="pulse"` / `"breathing"` now take effect while an element loads. Setting `loading-style` or `loading-class` on a custom element (`can-play`, `withSharedState`) now turns its loading treatment on; before, custom elements ignored them unless `loading-behavior` was also set.

- cfa607a: Adds `playhtml.people`, one place to see who's here and what they're doing. `playhtml.people.everyone` is everyone on the page (including you) as `Person` objects, `{ pid, name, color, isMe, presence }`. `people.me` is you: set `me.name` or `me.color` to save and show a new name or color. `people.setMyPresence(key, value)` sets one key of your page presence (`null` clears it), and `people.onChange(keys?, callback)` calls back now and when people join, leave, change their name or color, or change the watched presence keys. Cursor moves are skipped unless you pass `"cursor"`, and each person's cursor is at `person.presence.cursor`. Presence rooms expose the same API at `room.people`.

  Elements use the same names. Give an element a `defaultPresence`, then read `everyone` and `me` and call `setMyPresence(value)` (or a mutator, like `setData`) in its callbacks. Handles add `everyone`, `me`, `setMyPresence()`, and `onEveryoneChange(keys?, callback)`, which works before the element exists. In React, `usePeople(keys?)` returns `{ everyone, me, setMyPresence }`, the same object is on `usePlayContext().people`, and `withSharedState` / `<CanPlayElement>` take `defaultPresence` and pass `everyone`, `me`, and `setMyPresence` to render.

  Presence views and the presence objects passed to `shouldRenderCursor` / `getCursorStyle` now include `user` (`{ pid, name, color, isMe }`), and `onProximityEntered` receives it as a fourth argument. `user`, `playerIdentity`, `cursor`, and `isMe` are reserved presence keys. The earlier names keep working as deprecated aliases: `playhtml.users`, the `User` type, `playhtml.presence`, `room.presence`, `useUsers`, `usePresence`, `useCursorPresences`, `usePlayerIdentity`, `getMyPlayerIdentity`, `playerIdentity` on views, and the element `live` / `users` / `setLive` and awareness names. Nothing about stored or synced data changes.

### Patch Changes

- 3c3fe69: Person colors now read back as hex. New identities save their default colors as `#rrggbb` instead of `hsl()`, and `playhtml.people` (`me.color` and each person's `color`), the deprecated `playhtml.users`, `window.cursors.color` and cursor color events convert colors saved as `hsl()` or `rgb()` to hex. You can pass a person's color straight to `<input type="color">`, which only accepts hex. See-through colors keep their alpha as `#rrggbbaa`. Adds a `toHexColor()` helper to `@playhtml/common`.
- aae4796: Idle and background tabs send far less presence traffic. A tab now re-announces its presence once a minute instead of every 10 seconds, and stops while it is hidden, so a page nobody is actively using can go quiet. A hidden tab drops out of other people's presence after about two and a half minutes and reappears when it becomes visible. Cursor positions are no longer sent while nobody else is in the room; your cursor is sent as soon as someone joins.
- ecbcb0b: Person names are now trimmed and capped at 32 characters, and a blank name clears it. This applies when you set `people.me.name` and when reading names from other people or older saved identities. Setting `people.me.color` to something that isn't a CSS color (like `"banana"` or `"inherit"`) now throws an error and keeps the old color, and a saved color that isn't valid is replaced with a new default on load. Adds `normalizePersonName` and `isValidPersonColor` helpers to `@playhtml/common`.
- Updated dependencies [3c3fe69]
- Updated dependencies [cfa607a]
- Updated dependencies [ecbcb0b]
  - @playhtml/common@0.11.0

## 2.15.1

### Patch Changes

- 429e950: Avoid rendering live elements twice when a user's name, color, or identity changes.
- bd63ccf: Elements and page data keep syncing when several people create them at the same moment. Before, if a shared element first appeared on multiple pages at once (for example, a React `withSharedState` component that mounts after shared state changes), some pages would stop seeing updates and their own changes would not reach anyone else. The same could happen to a `createPageData` channel opened on several pages at once. Those pages now switch to the shared copy and stay in sync.
- 3c05934: The cursor client can now tell you whose cursor is drawn at a point on screen (`getCursorIdAt(x, y, slop)`). Other people's cursors ignore pointer events, so this lets a tap or click pick a person, for example to open a menu next to their cursor on a phone.
- 1ab8866: Less network traffic and a smaller download. `setData` on a list now sends only the items that changed, so editing one entry in a long list no longer resends the whole list or grows the room's saved history by a full copy each time. Rapid `setData` calls, such as updates on every pointer move, are batched into at most 20 messages a second; the first change still goes out right away. The build is minified with source maps, and the cursor code only downloads on pages that enable cursors, which cuts the default download from 110 KB to 65 KB gzipped.
- b619ac1: Fix the `PlayEvent.onEvent` type so listeners receive the dispatched `eventPayload` directly, matching what playhtml already passes at runtime. Typed listeners such as `onEvent: ({ emoji }: { emoji: string }) => ...` now type-check without casts.
- ab3a57c: Reduce page setup and navigation work on pages with many elements unrelated to PlayHTML.
- d294c84: Clearing a cursor render filter with `configure({ shouldRenderCursor: undefined })` now shows previously hidden remote cursors right away instead of waiting for their next movement.
- 95d2dbc: Avoid rebuilding the room's user list when updating elements without local or remote live state.
- bfe0120: Reconnects are steadier. After a room is reset, a reconnecting page now always sends the room's latest reset marker, even when the browser blocks localStorage, and a fresh page that joins with an older marker stays connected instead of reloading its room. Presence reconnects are spread out over a few seconds after a server restart, and other people's cursors stay put through a brief reconnect instead of fading out and back in.
- Updated dependencies [1ab8866]
- Updated dependencies [b619ac1]
  - @playhtml/common@0.10.1

## 2.15.0

### Minor Changes

- 35088f1: Add the element `live`, `users`, `setLive`, and `update` APIs so one renderer can combine shared state with current per-user values and identity. Existing awareness and `updateElement` names remain available as deprecated compatibility aliases.

### Patch Changes

- 9f3e2c3: Avoid opening a redundant collaborative-document connection when cursors use a dedicated presence room, preventing repeated reconnections and unnecessary request load.
- 74e4d35: Make `playhtml.register(elementOrId, initializer)` the recommended vanilla API for custom elements using either `updateElement` or `view`. Callers can pass an existing HTML element or register by id before the element exists. Registered initializers bind through the standard setup path without being copied onto DOM elements, while direct element-property configuration remains supported for compatibility.
- db2f919: Allow nullable page data to be cleared with `setData(null)` or an updater returning `null` after holding an object or array. Subscribers receive the cleared value, and the channel can be populated again.
- 8301126: Switch shared rooms after client-side navigation commits the destination URL, so pushState and replaceState updates use the destination page's data.
- ad66821: Page-data channels can now update primitive roots with functional updates that return the next value.
- 23e3b32: Avoid reinitializing bound elements during repeated page scans and limit local awareness updates to the element that changed, reducing navigation and presence overhead on pages with many PlayHTML elements.
- 6c0a07e: Use the realtime presence transport for user discovery across cursor settings, tabs, and reconnects. Prevent a previous self identity appearing as another visitor after an identity change, and keep multi-tab identity selection consistent. Presence subscriptions refresh when participants change identity, existing user-list subscribers receive room changes when another subscriber joins, and element presence clears departed-room participants after navigation.
- 9c4cbed: Coalesce synchronous primitive page-data notifications and skip user-list updates when only cursor position changes, reducing repeated work for data and presence subscribers.
- 6c0a07e: Clear loading indicators on elements registered before initialization so they become interactive when shared data is ready.
- fb24e9b: Preserve the embedding page's room namespace for `srcdoc` examples so stable element IDs reconnect to their existing shared data.
- Updated dependencies [35088f1]
- Updated dependencies [74e4d35]
- Updated dependencies [c549849]
- Updated dependencies [ad66821]
- Updated dependencies [75c1cce]
  - @playhtml/common@0.10.0

## 2.14.1

### Patch Changes

- f8753dc: Receive realtime presence messages reliably in Firefox so remote cursors and presence controls appear.
- abf44f6: Preserve function-valued initialization options when they are the only configuration so dynamic rooms and error handlers run as declared.
- 4b19169: Reapply cursor visibility filters immediately when their configuration changes so custom presence views can replace an existing cursor without waiting for that person to move again.

## 2.14.0

### Minor Changes

- ee236da: Removes internal dead code and the deprecated `additionalSetup` initializer field. Use `onMount` instead. Runtime behavior is unchanged.
- 90e703d: Page presence now syncs over the generic realtime presence transport. If the realtime connection can't be reached, playhtml now logs a single clear console error that presence is degraded instead of failing silently.
- d18ccee: Add a `playhtml.users` module for durable user identity (name and color) that works whether or not cursors are enabled. `playhtml.users.me` exposes your own identity (`name`, `color`, `pid`) with setters that persist and publish to the room. `playhtml.users.getAll()` returns an array of everyone currently in the room, and `playhtml.users.onChange(callback)` subscribes to join/leave/identity changes. In React, the new `useUsers()` hook gives a reactive roster, and `usePlayerIdentity()` no longer requires `cursors: { enabled: true }`.

  Identity now lives in one place: `window.cursors.color` and `window.cursors.name` are thin delegates to `playhtml.users.me`, `window.cursors.allColors` is derived from the room's users (its undocumented setter is removed), identity changes republish to peers (previously a name or color change on a page without cursors never reached other visitors), and the browser extension's injected identity is adopted without cursors enabled. `playhtml.elementHandlers` remains available for compatibility but is deprecated; use `playhtml.getHandle(elementId, tag)` to interact with a bound element.

### Patch Changes

- 90e703d: Element awareness (`setMyAwareness` / `updateElementAwareness`) now syncs over the generic realtime presence transport
- d70d7c3: Mark the packages as ESM-only instead of advertising CommonJS entry points that could not load their exports. The `playhtml/leafEditor` subpath now provides declarations that type-check with NodeNext module resolution.
- Updated dependencies [ee236da]
- Updated dependencies [d70d7c3]
- Updated dependencies [d18ccee]
  - @playhtml/common@0.9.0

## 2.13.2

### Patch Changes

- cd1ebf9: Allow `can-play` elements to render from element awareness alone when `myDefaultAwareness` is paired with `updateElementAwareness`, and report incomplete initializer pairs with specific diagnostics.
- 7c1bdda: Coalesce can-mirror DOM observer writes before syncing so many simultaneous element mutations send a single shared document update instead of one update per element.
- 5a32af7: Clean up built-in element listeners when an element is removed so remounting and dragging do not leave stale handlers active, and install listeners when callbacks are added after setup.
- b3f20bb: Update playhtml's default PartyKit hosts to the Cloudflare WAF-protected custom API domains so production pages connect through `api.playhtml.fun` and staging pages connect through `api-staging.playhtml.fun`.
- 4a1711c: Defer loading the development toolbar until development mode is enabled so production runtime bundles do not include that code path.
- dca1704: Restrict presence player identities to public fields, strip profile-only fields from generated identities, and allow custom presence values larger than 4 KiB.
- 252acd0: Apply `can-move-bounds` only while dragging so setup preserves initial CSS layout and persisted positions instead of rewriting them from pre-insertion or client-specific geometry.
- 1f8cf34: Add inline editing for existing primitive state leaves in the playhtml development toolbar, so developers can update string, number, boolean, and null values without replacing whole JSON blobs.
- c5083b7: Clean up cursor chat keyboard, timer, and DOM resources when cursor presence is destroyed.
- Updated dependencies [cd1ebf9]
- Updated dependencies [dca1704]
- Updated dependencies [252acd0]
  - @playhtml/common@0.8.2

## 2.13.1

### Patch Changes

- 77bb3cc: Fix element awareness (`updateElementAwareness` / `setMyAwareness`) not syncing updates to other clients. The awareness write mutated the current local state object in place, which defeated the y-protocols deep-equality check that decides whether to emit the `change` event — so after the initial value, subsequent updates were applied locally but never broadcast. Element awareness now writes a fresh state object on each update so peers receive every change.

## 2.13.0

### Minor Changes

- ca1ebee: Add `playhtml.configure(options)` to declare init options separately from connecting, and make config first-declaration-wins uniformly across all options.

  Previously `init(options)` both declared config and connected, first-call-wins — so on a page with no single top-level init (Astro islands, multi-page apps, multiple React roots), an option-less `init()` from one place could win the race and silently drop the config another place intended (e.g. cursors never turning on). Now you can call `configure({ cursors: { enabled: true }, ... })` once, up front, from wherever owns the config; later `init()` / component mounts just ensure playhtml is running and pick up the declared config regardless of order. `init(options)` still works exactly as before when you only have one call site. A later call that passes genuinely conflicting options warns and is ignored (config is locked to the first declaration); passing the same options again, or none, is quiet.

### Patch Changes

- f8bc35d: Keep can-grow hover handling from adding duplicate leave and keyboard listeners during repeated hover events.
- e76abb7: Keep PlayHTML-managed local DOM state out of `can-mirror` persistence, including inspector highlights, devtools labels, loading markers, and hover/focus attributes, so mirrored elements can still be inspected and reset without saving tool UI state.
- b3568ab: Keep element awareness scoped to the page room, preserve existing local awareness when handlers bind, and clear element awareness snapshots when peers leave so callbacks and views stop seeing stale ephemeral user state. Keep the React package test harness aligned with the configured initialization path.
- 44e599d: Make `can-move-bounds` clamp the full element inside its bounds by default, account for the element's starting position within the bounds container, normalize persisted out-of-bounds positions on mount, and keep fast edge drags pinned while synced position updates catch up. Explicit `min-visible` settings can still allow partial overhang when that behavior is wanted.
- Updated dependencies [f8bc35d]
- Updated dependencies [e76abb7]
- Updated dependencies [44e599d]
  - @playhtml/common@0.8.1

## 2.12.0

### Minor Changes

- b56ebd7: Add a reactive `view` API for vanilla `can-play` (RFC #95). Custom capabilities can now render declaratively from state instead of hand-mutating the DOM.

  **This API (`register` / `define` / `view` and the element handle) is experimental** — purely additive (the imperative `can-play`/`updateElement` path and `@playhtml/react` are unchanged), but the surface may change in a future minor based on feedback ([#95](https://github.com/spencerc99/playhtml/issues/95)).
  - **`view`** — a new optional field on the capability definition. It's a pure function from state to a [lit-html](https://lit.dev/docs/libraries/standalone-templates/) template that playhtml patches into the element on every data/localData/awareness change. Mutually exclusive with `updateElement` (and with element-level `onClick`/`onDrag`, which move into the template as `@click` etc.).
  - **`playhtml.register(elementId, init)`** — binds a `view`/`updateElement` initializer to a single element by id and returns a handle (`getElement`, `getData`, `setData`, `setLocalData`, `setMyAwareness`, `requestUpdate`, `unregister`) for reads/writes from outside the view. Callable before or after `init()` and before or after the element exists.
  - **`playhtml.define(tagName, init)`** — registers a reusable capability under an attribute name; every element carrying it binds, including ones rendered later by a view. The imperative counterpart of `init({ extraCapabilities })`.
  - **`playhtml.getHandle(elementId, capability?)`** — returns a handle for any bound element; pass the capability name to disambiguate when one element has several.
  - **`requestUpdate()`** (handle + event/`onMount` context) re-runs a view without a data change, for clock-driven views (timers, relative-time labels). No-op for non-view elements.
  - **`setLocalData`** now accepts a mutator function and, in view mode, re-renders — so per-user UI state lives in `localData`.
  - **Composition** — a view can render mount points for other capabilities (e.g. a chat list rendering one `<div can-chat>` per room). They bind as they appear and tear down when removed from a keyed list (running `onMount` cleanup, preserving shared data), so churning lists don't leak handlers.
  - **`onMount`** may return a cleanup function, run on removal/`unregister()`, so rAF loops, timers, and listeners don't leak.
  - `html`, `svg`, `nothing`, `repeat`, `classMap`, and `styleMap` are re-exported from `playhtml` (lit-html ships in core; `unsafeHTML` is intentionally not re-exported so interpolated values stay auto-escaped).

  Guardrails: `setData`/`setLocalData`/`setMyAwareness` called synchronously during a render are rejected (re-render-loop protection); a `setData` mutator that returns an object warns in development. Existing `updateElement`-based capabilities are unaffected — `view` is purely additive.

### Patch Changes

- 081cc95: Improve can-play setup errors so invalid element initializers report which required properties are missing or invalid.
- d0a0bbc: Refresh the development-mode data viewer when element data changes so the open Data tab stays in sync while debugging.
- c42588c: Fix presence subscriptions so they continue receiving awareness updates after the underlying provider is rebuilt.
- fb2b6d5: Fix `setupPlayElement(..., { ignoreIfAlreadySetup: true })` so it actually skips elements that are already registered.
- Updated dependencies [b56ebd7]
  - @playhtml/common@0.8.0

## 2.11.3

### Patch Changes

- a091c11: Keep `can-play` element properties scoped to `can-play` when an element also uses a built-in capability, so custom state can compose with built-in behavior such as `can-move`.
- 5e603e5: Set up playhtml capability descendants created by can-mirror state so mirrored dynamic elements become interactive without an extra DOM setup pass.

## 2.11.2

### Patch Changes

- 95ace2b: Keep the React bindings connected to the app-provided playhtml runtime so package managers do not install a separate nested playhtml client for React wrappers, and expose the shared React-facing API through playhtml so React consumers only depend on one compatibility boundary.

## 2.11.1

### Patch Changes

- 22dae41: Move cursor motion onto PlayHTML's realtime presence transport, add shared protocol validation for presence messages, coalesce pointer work per animation frame, adapt cursor publish rates as active room load grows, expire stale cursor positions, and keep cursor movement out of persistent shared data.
- d7ffb66: `can-duplicate` and `can-duplicate-to` now accept an element id, an id with a leading `#`, or any CSS selector — the same resolution `can-move-bounds` already used. Previously `can-duplicate="#my-template"` silently failed because the value was passed straight to `getElementById`. Clone ids are now derived from the resolved template element's own id, so a selector or `#`-prefixed value still produces valid clone ids.
- Updated dependencies [22dae41]
- Updated dependencies [18d2891]
- Updated dependencies [d7ffb66]
  - @playhtml/common@0.7.2

## 2.11.0

### Minor Changes

- 60ccf22: `init`'s `room` option now accepts a function (`() => string`), not just a
  string. A function room is re-invoked on every SPA navigation, so a
  path-derived room follows the URL the same way the default room does; a static
  string still stays fixed for the page's lifetime.

  On a room change during SPA navigation, the Yjs doc is now re-initialized so
  the new room starts clean — page data AND element data reset to the new room,
  the same as a full page reload. Previously the doc was reused across rooms, so a
  previous room's data bled into the next one. The doc is discarded and recreated
  (not deleted from), so no delete tombstone syncs back and destroys the original
  room's persisted data on a round trip. Same-room navigation (hash changes, a
  static explicit room, unchanged path) does not reset — data persists across the
  route change as before.

### Patch Changes

- 60ccf22: Allow passing a function-valued `room` so `handleNavigation()` can recompute it on route changes.
- 8b0e546: Handle server room-reset messages by reconnecting the current room in place before falling back to a page reload, so admin data restores can update connected clients with less visible disruption.
- Updated dependencies [9df0417]
  - @playhtml/common@0.7.1

## 2.10.1

### Patch Changes

- 3414751: `cursorClient.configure({ playerIdentity })` now emits `color` and `name` events when the identity's color or name changes, mirroring the `window.cursors` setters. This makes identity injected through `configure()` — including the extension's `playhtml:configure-identity` bridge — reactively update subscribers (e.g. the React context behind `usePlayerIdentity()`), instead of silently changing only the internal state.
- 0a155a3: Report duplicate playhtml element IDs during registration and surface duplicate ID groups in the development UI so developers can find shared-data collisions.
- 10d5683: Fix local element cleanup and React registration stability so remounted playhtml elements can register replacement handlers without keeping stale drag state.
- 7f6e3de: Fix `playhtml.presence.getPresences()` collapsing multi-tab awareness entries non-deterministically. When a user has the site open in multiple tabs, all tabs share one publicKey (stableId) but have distinct clientIDs. The previous implementation overwrote in iteration order, so a backgrounded tab's `active: false` could clobber the foreground tab's `active: true` in the consumer's view. Self now always reflects the local tab's state; remote peers with multiple tabs are collapsed deterministically (highest clientID wins).
- 9f33c3c: `presence.onPresenceChange` now replays the current presence snapshot to the callback immediately on subscribe, instead of waiting for the next awareness change. Late subscribers previously missed state that peers had already broadcast — for example, a peer who set a presence field before you joined the room would stay invisible to your listener until they changed it again.
- 251b41d: Expose `playhtml.syncedStore` as a read-only inspection view so browser scripts cannot mutate shared element data directly. Element updates still go through playhtml's normal `setData()` path, while administrative data edits remain handled by the admin console.

## 2.10.0

### Minor Changes

- 278e7d2: `can-move` now supports a declarative `can-move-bounds` attribute that clamps a draggable element to a specific container. Set the value to the container's id (`can-move-bounds="arena"` or `can-move-bounds="#arena"`) or any CSS selector. The element can partially hang off the container edges — by default `max(25% of element size, 60px)` stays inside on every edge so readers always have something to grab — while the cursor itself is unconstrained and a fast drag past the edge won't fling the element back in the opposite direction.

  Tune the keep-visible slice with two optional attributes:
  - `can-move-bounds-min-visible` (0–1) — fraction of the element to keep visible. Use `1` to pin fully inside (legacy strict clamp), `0` to drop the fraction constraint.
  - `can-move-bounds-min-visible-px` (pixels, default 60) — absolute floor, useful when an image has transparent padding that would otherwise let the visible paint slip out. The effective slice is `max(fraction × size, pxFloor)`.

  Set both to `0` to opt fully out of the keep-visible guarantee.

  ```html
  <div id="fridge">
    <div can-move can-move-bounds="fridge" id="magnet-a">🍎</div>
    <div
      can-move
      can-move-bounds="#fridge"
      can-move-bounds-min-visible="0.5"
      can-move-bounds-min-visible-px="0"
      id="magnet-b"
    >
      🥐
    </div>
  </div>
  ```

  In React, `<CanMoveElement>` gets typed `bounds`, `boundsMinVisible`, and `boundsMinVisiblePx` props that map to the same attributes:

  ```tsx
  import { CanMoveElement } from "@playhtml/react";

  <CanMoveElement bounds="fridge" boundsMinVisible={0.5} boundsMinVisiblePx={0}>
    <div id="magnet">🧲</div>
  </CanMoveElement>;
  ```

  Exported from `@playhtml/common`: `CanMoveBounds`, `CanMoveBoundsMinVisible`, `CanMoveBoundsMinVisiblePx`.

- 4803cc5: Add `playhtml.ready` and `playhtml.isLoading` as public lifecycle signals. Concurrent `playhtml.init()` calls now share the same readiness promise, so multiple React roots can safely mount providers without one root marking itself ready before the singleton has finished syncing.

  `<PlayProvider>` still bootstraps playhtml when rendered with or without `initOptions`, preserving the existing bare-provider behavior while using the shared readiness signal for React context loading state.

- 234d732: SPA navigation compatibility. playhtml now detects client-side navigation (Astro ViewTransitions, React Router, Next.js, htmx boost, Turbo) via the browser's Navigation API and `popstate`, rebuilding rooms and rescanning the DOM as URLs change.

  New public API:
  - `playhtml.handleNavigation()` — manual trigger for routers that bypass both Navigation API and `popstate`.
  - `CursorOptions.container` accepts `HTMLElement | string | (() => HTMLElement | null)` — cursor DOM and styles mount inside this element, so marking it with `transition:persist` (or equivalent) keeps cursors across body-swaps.
  - `<PlayProvider>` accepts a `pathname` prop that calls `playhtml.handleNavigation()` when it changes, and a `RefObject` for `cursors.container`.
  - `playhtml:navigated` CustomEvent fires on `document` after each navigation, with `detail.room`.

  See https://playhtml.fun/docs/advanced/navigation/ for framework-specific usage.

### Patch Changes

- c8d1f9b: Cursors now anchor to content when the cursor `container` has its own CSS transform (e.g. a pannable, zoomable canvas). The library reads the live transform matrix from `getComputedStyle()` and stores cursor coordinates in the container's local coordinate space, so two clients with different pan/zoom agree on a cursor's content position; each viewer's CSS transform then maps that position to their own viewport pixels. Default behavior is unchanged when `container` is `document.body` (no transform → identity matrix).
- 07747ee: Update the y-partyserver provider dependency used by playhtml.
- 43d1353: presence: ensure `playerIdentity` is populated on all presence rooms, not only the cursor room. Previously `PresenceView.playerIdentity` was read exclusively from the cursor client's awareness field, so remote peers in any presence room created via `playhtml.createPresenceRoom()` arrived with `playerIdentity: undefined`. Each presence API instance now writes its own identity into a dedicated `__playhtml_identity__` awareness field; `buildViewFromState` falls back to it when the cursor field is absent.
- Updated dependencies [278e7d2]
- Updated dependencies [a0936aa]
  - @playhtml/common@0.7.0

## 2.9.0

### Minor Changes

- cd467ce: Add page-level shared data and presence API
  - `playhtml.createPageData(name, default)` for named persistent data channels not tied to DOM elements
  - `playhtml.presence` for unified per-user presence with named channels, `isMe` flag, and channel-scoped `onPresenceChange`
  - Deprecate `playhtml.cursorClient` in favor of `playhtml.presence`

- 6b0964f: Add `playhtml.createPresenceRoom(name)` — creates a domain-scoped presence-only room connection. Returns a `PresenceRoom` with a `PresenceAPI` instance and a `destroy()` cleanup function. Useful for cross-page coordination like lobbies, page directories, and ambient social awareness without cursor rendering overhead.

### Patch Changes

- bdfa16f: Fix phantom duplicate cursors when same user has multiple tabs open on the same URL. Cursors are now deduplicated by publicKey instead of Yjs clientId. Also fixes scroll lag for inactive cursors by switching absolute-mode cursors to position:absolute (browser-native scroll compositing) and replacing the 150ms scroll debounce with requestAnimationFrame throttle.
- Updated dependencies [cd467ce]
- Updated dependencies [6b0964f]
  - @playhtml/common@0.6.0

## 2.8.0

### Minor Changes

- 09e380f: Add cursor zones: elements can be registered as zones so that remote cursors are positioned relative to the zone element rather than using absolute viewport coordinates. This enables accurate cursor presence within scrollable containers, embedded editors, and other bounded regions. Adds `CursorZonePosition` type and `zone` field to cursor presence in common, cursor zone registry with zone-relative broadcasting and rendering in the core library, and `useCursorZone` hook with `registerCursorZone`/`unregisterCursorZone` on PlayContext in React.

### Patch Changes

- b7fc2e6: Fix built-in tag types (can-move, can-spin, etc.) ignoring custom properties set via withSharedState. Previously, only can-play elements read custom defaultData, onDrag, and other overrides from the DOM element. Now built-in tag initializers are merged with any custom properties, allowing withSharedState users to override defaultData and handlers for built-in capabilities. Also fix React setData/setMyAwareness callbacks to look up element handlers by actual tag instead of hardcoding can-play.
- 2d16755: Fix room normalization: strip www. prefix so that www.example.com and example.com resolve to the same room. Use "LOCAL" identifier for file:// protocol rooms (empty host) to make them easily identifiable for cleanup. Default cursor coordinate mode changed to absolute so cursors track document position across scroll and zoom.
- Updated dependencies [09768d4]
- Updated dependencies [09768d4]
- Updated dependencies [09e380f]
- Updated dependencies [2d16755]
  - @playhtml/common@0.5.0

## 2.7.0

### Minor Changes

- 90fa88a: Add cursor animation API: `triggerCursorAnimation(stableId, animationClass, durationMs)` applies a CSS class to a cursor element for a given duration. Includes self-cursor support via a temporary ghost cursor element, animation stacking prevention, and guards to prevent position/visibility updates from interfering with active animations. Also improves coordinate conversion to account for browser zoom via visualViewport.

## 2.6.0

### Minor Changes

- 1427a62: Add cursor presence and stable awareness APIs with improved element awareness scoping

  This release adds new APIs for accessing cursor positions and per-user awareness data keyed by stable user IDs, eliminating the need to access internal providers directly.

  **New Cursor Presence APIs:**

  ```typescript
  // Get all cursor presences (slim shape, keyed by stable ID)
  const presences = playhtml.cursorClient.getCursorPresences();

  // Subscribe to cursor presence changes
  const unsubscribe = playhtml.cursorClient.onCursorPresencesChange(
    (presences) => {
      // presences is Map<string, CursorPresenceView>
    },
  );

  // Get my stable player identity
  const identity = playhtml.cursorClient.getMyPlayerIdentity();
  const stableId = identity.publicKey; // Persists across sessions
  ```

  **New Awareness API - awarenessByStableId:**

  Element awareness is now provided keyed by stable user ID in addition to the array format:

  ```typescript
  // Core playhtml
  updateElementAwareness: ({ awareness, awarenessByStableId }) => {
    const userDrunkLevel = awarenessByStableId.get(stableId)?.drunkLevel;
  };

  // React withSharedState
  withSharedState(({ data, awareness, awarenessByStableId, myAwareness }) => {
    const userDrunkLevel = awarenessByStableId.get(stableId)?.drunkLevel;
    // ...
  });
  ```

  **New React Hook:**

  ```typescript
  import { useCursorPresences } from "@playhtml/react";

  function MyComponent() {
    const cursorPresences = useCursorPresences();
    // Map<string, CursorPresenceView> keyed by stable ID
  }
  ```

  **Breaking Change - Awareness Scope:**

  Element awareness now follows cursor scope instead of always being page-specific:
  - If cursors are configured with `room: "domain"`, element awareness is domain-wide
  - If cursors are configured with `room: "page"`, element awareness is page-specific
  - If cursors are configured with `room: "section"`, element awareness is section-specific

  This is more intuitive (your user state follows you) but may affect apps that relied on the old behavior. To restore page-specific awareness when cursors are domain-wide, you can configure cursors to use page scope separately.

  **Benefits:**
  - Stable user IDs (`playerIdentity.publicKey`) persist across page refreshes
  - No need to access `(playhtml.cursorClient as any).provider` - use clean public APIs
  - Easier to correlate cursor positions with user-specific awareness data
  - Awareness scope matches cursor scope for more intuitive behavior

- 3e385c7: Add composable cursor room configuration with filtering and styling options.
- 7cc91bd: Add `deleteElementData` API for cleaning up orphaned element data

  This release adds a new `deleteElementData(tag, elementId)` function to both the core `playhtml` package and the React wrapper. This function allows you to clean up orphaned data when elements are deleted, preventing accumulation of stale data in the database.

  **Usage:**

  ```tsx
  import { deleteElementData } from "@playhtml/react";

  // Or access via playhtml object
  import { playhtml } from "@playhtml/react";
  playhtml.deleteElementData("can-move", elementId);
  ```

### Patch Changes

- Updated dependencies [1427a62]
- Updated dependencies [3e385c7]
  - @playhtml/common@0.4.0

## 2.5.1

### Patch Changes

- Updated dependencies [8580d25]
  - @playhtml/common@0.3.1

## 2.5.0

### Minor Changes

- 60666b0: Handle shared elements. Declare a shared element via `shared` attribute, and reference it on other pages / domains via `data-source` attribute. Simple permissioning is supported for read-only and read-write.

### Patch Changes

- 325bfde: Make cursor handling reactive in react package, migrating from `getCursors` -> `cursors` in `PlayContext`.
- Updated dependencies [325bfde]
- Updated dependencies [60666b0]
  - @playhtml/common@0.3.0

## 2.4.1

### Patch Changes

- 162cfe9: Add localStorage persistence for cursor names and colors

  Previously, user cursor names and colors were randomly generated on each page visit, creating a confusing experience where users would have different identities across sessions. This update introduces localStorage persistence so users maintain consistent cursor identity.

  **Key Changes:**
  - Added `generatePersistentPlayerIdentity()` function that saves/loads identity from localStorage
  - Enhanced `setColor()` and `setName()` methods to persist changes automatically
  - Added `getCursors()` function to PlayContext for better React integration
  - Updated presence indicator in experiment 7 to show real-time user presence by color

  **Breaking Changes:**
  None - this is backward compatible and enhances the existing experience.

  **Migration:**
  No migration needed. Existing users will get a new persistent identity on their next visit, and from then on it will be preserved across sessions.

- 09298ae: Remove unused y-indexeddb dependency
- Updated dependencies [162cfe9]
  - @playhtml/common@0.2.1

## 2.4.0

### Minor Changes

- 335af8b: Add dynamic cursor configuration API, fix visibility threshold, and add custom cursor renderer.

## 2.3.0

### Minor Changes

- 639c9b3: Real-time cursor tracking system with proximity detection, chat, and global API

### Patch Changes

- Updated dependencies [639c9b3]
  - @playhtml/common@0.2.0

The format is based on Keep a Changelog and this project adheres to Semantic Versioning.

## 2.2.1 - 2025-08-25

### Added

- Default loading states for all playhtml elements while waiting for initial sync
- Loading style options: `breathing` (default), `pulse`, `fade`, `none`
- Custom loading class support via `loading-class` attribute
- `can-play` elements default to no loading state for maximum customization flexibility

### Changed

- Elements are now visually disabled (`pointer-events: none`) during loading state
- Improved initial page load experience with consistent loading feedback

## 2.2.0 - 2025-08-19

### Added

- SyncedStore-backed nested CRDT support by default (dataMode = "syncedstore"), enabling automatic conflict resolution for arrays/objects under `data`.
- Mutator form for `setData`: `setData(draft => { ... })` now supported across core and React wrappers, providing merge-friendly edits to nested structures.
- Replacement semantics for `setData(value)` clarified and enforced for canonical snapshot updates (e.g., can-mirror).

## 2.1.6 - 2024-04-17

- fix bug with native image dragging conflicting with playhtml draggable elements.

## 2.1.2 - 2024-01-30

- align dependencies

## 2.1.1 - 2024-01-30

- added an `init.js` file export which can be imported to auto-initialize with default settings. Designed to be simplest way to get started with playhtml.

## 2.1.0 - 2024-01-27

- **NEW FEATURE** Added eventing support for imperative logic like showing confetti whenever someone clicks a button which don't depend on a reacting to a data value changing. See the README under "eventing" for more details on how to set this up.
- **BREAKING CHANGE** Changed the hash function used to generate element ids to be a stable length for long-term scalability. This will cause all elements without an `id` to be re-created to lose any persistent historical data. This was done to avoid duplicates and to swap to using a standard-length hash function (SHA-1). We still recommend you setting a unique `id` for each element to avoid any potential duplicates in the future, and using `selectorId` will not be affected by this change.

## 2.0.16 - 2024-01-04

- **BREAKING CHANGE** deprecated using non-object values as `defaultData` for elements. If you were using a single value before, instead, use an object with a `value` key. e.g. `defaultData: { value: "my value" }`. This allows for easier extension of the data in the future.
- **BREAKING CHANGE** deprecated `playhtml.init()` automatically being called to avoid side-effects upon import. This has been replaced with a new `init` file that you can directly import if you'd like to auto-initialize without any settings. See the README for more details.
- exported `setupPlayElements` to call to look for any new elements to initialize

## 2.0.7 - 2023-10-02

- upgrading y-partykit and yjs to latest for improved performance

## 2.0.5 - 2023-09-11

- fixed an error with setting up elements before the provider was synced which lead to incorrect initial element states that didn't sync.
- Removed the `firstSetup` export accordingly to allow for optimistically setting up elements even before `playhtml` is initialized.
- Added `removePlayElement` to handle removing upon unmounting or removal of an element from the DOM to clear up the state.

## 2.0.4 - 2023-09-07

- added @playhtml/react library
- added `firstSetup` export from playhtml for raising error if it hasn't been initialized.
- cleaned up exports

## 2.0.2 - 2023-08-23

- handle deprecated import version by using a timeout. This adds a significant delay to the initialization of any client using the old method and logs a warning.

## 2.0.0 - 2023-08-23

- **BREAKING CHANGE**: Changed the initializing of playhtml to be an explicit call of `playhtml.init()` from just a normal import. You can still use the old code if you pin the import to any version 1.3.1 (e.g. use `https://unpkg.com/playhtml@1.3.1` as the import source).

**OLD CODE:**

```html
<script type="module" src="https://unpkg.com/playhtml"></script>
<link rel="stylesheet" href="https://unpkg.com/playhtml/dist/style.css" />
```

**NEW CODE:**

```html
<script type="module">
  import "https://unpkg.com/playhtml";
  playhtml.init();
  // Optionally you could call
  // playhtml.init({
  //  room: window.location.pathname,
  //  host: "mypartykit.user.partykit.dev"
  // })
</script>
<link rel="stylesheet" href="https://unpkg.com/playhtml/dist/style.css" />
```

This change allows for more flexible use of the package, including specifying a partykit host and room.

- was accidentally importing all my files for the website into the package, blowing it up to 4MB. I've fixed this and compressed down the `.d.ts` types file to just what is needed, so the package is down to 360KB. It should load much faster on websites now :)

## 1.3.1 - 2023-08-09

- Removed unused code and consolidated types in `types.ts`

## 1.3.0 - 2023-08-07

- Added support for `can-duplicate` capability to duplicate elements. Make factories for playhtml elements!!

## 1.2.0 - 2023-08-03

- Added support for yjs's `awareness` protocol to handle synced data that shouldn't be persisted.
