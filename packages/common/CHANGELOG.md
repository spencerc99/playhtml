# @playhtml/common

## 0.12.1

### Patch Changes

- 3058bc1: A `can-mirror` element now leaves the contents of a nested `can-mirror` to that nested element. The outer element no longer re-sends nested changes (typing inside a nested card synced twice before) or puts an outdated copy of the nested contents back for a moment when it updates, which made outer updates on a board of 50 mirrored cards about twice as fast.
- aaf6649: Fix names and colors across tabs, people missing because of a slow clock, cursor placement, and unsafe cursor colors.
- aaf6649: Elements with `data-source` that are added late now sync, follow their source's read-only setting, and no longer break the page when the value is badly written.
- 16cd238: Fix fields, links, and buttons inside draggable elements, several `can-duplicate` buttons on one page, and lost or mixed-up `can-mirror` content.

## 0.12.0

### Minor Changes

- aaba74d: Removed the `debounceMs` element option and `setDataDebounced`, which never had any effect; delete them from your code if TypeScript flags them.

### Patch Changes

- cc47b96: `can-mirror` elements now share presence only while someone is hovering or focusing them, instead of publishing an idle `{ hover: false, focus: false }` for every element on load. Pages with hundreds of mirrored elements no longer hit the element presence limit, so hover and focus sync on every element again, and the "Element awareness exceeded 8 shards" console error is logged once instead of on every hover.
- 433b275: Each playhtml element's random `--jiggle-delay` animation offset is now a valid value, so the staggered jiggle actually applies in browsers. `can-mirror` treats it as local to each visitor: it isn't shared or saved, and applying someone else's styles keeps your own offset.
- 0158f72: `can-mirror` sends and computes much less. Typing in an input inside a mirrored element now syncs only that input's value, instead of re-sending the whole element on every keystroke (about 38KB per key with 200 siblings, now a few dozen bytes). Adding or removing a child syncs only the children that changed, instead of the whole list, and adding many children at once no longer freezes the page (200 appends went from about 1s to about 40ms).
- 1ee1b8b: Setup and dev tools fixes: playhtml starts when `localStorage` is blocked, a built-in capability given its own update callback now sets up (which fixes `<CanHoverElement>` in `@playhtml/react`), dev mode cleans up on teardown, and `listSharedElements()` reports `shared="ro"` as read-only.
- aaba74d: Teardown and listener fixes: `deleteElementData` and `resetPlayHTML()` now fully tear down elements and play event listeners, `element.reset()` restores the default data, `can-mirror` and `can-hover` remove their listeners, `can-grow` shows the not-allowed cursor at its maximum size, and a throwing listener no longer stops the others.

## 0.11.0

### Minor Changes

- cfa607a: Adds `playhtml.people`, one place to see who's here and what they're doing. `playhtml.people.everyone` is everyone on the page (including you) as `Person` objects, `{ pid, name, color, isMe, presence }`. `people.me` is you: set `me.name` or `me.color` to save and show a new name or color. `people.setMyPresence(key, value)` sets one key of your page presence (`null` clears it), and `people.onChange(keys?, callback)` calls back now and when people join, leave, change their name or color, or change the watched presence keys. Cursor moves are skipped unless you pass `"cursor"`, and each person's cursor is at `person.presence.cursor`. Presence rooms expose the same API at `room.people`.

  Elements use the same names. Give an element a `defaultPresence`, then read `everyone` and `me` and call `setMyPresence(value)` (or a mutator, like `setData`) in its callbacks. Handles add `everyone`, `me`, `setMyPresence()`, and `onEveryoneChange(keys?, callback)`, which works before the element exists. In React, `usePeople(keys?)` returns `{ everyone, me, setMyPresence }`, the same object is on `usePlayContext().people`, and `withSharedState` / `<CanPlayElement>` take `defaultPresence` and pass `everyone`, `me`, and `setMyPresence` to render.

  Presence views and the presence objects passed to `shouldRenderCursor` / `getCursorStyle` now include `user` (`{ pid, name, color, isMe }`), and `onProximityEntered` receives it as a fourth argument. `user`, `playerIdentity`, `cursor`, and `isMe` are reserved presence keys. The earlier names keep working as deprecated aliases: `playhtml.users`, the `User` type, `playhtml.presence`, `room.presence`, `useUsers`, `usePresence`, `useCursorPresences`, `usePlayerIdentity`, `getMyPlayerIdentity`, `playerIdentity` on views, and the element `live` / `users` / `setLive` and awareness names. Nothing about stored or synced data changes.

### Patch Changes

- 3c3fe69: Person colors now read back as hex. New identities save their default colors as `#rrggbb` instead of `hsl()`, and `playhtml.people` (`me.color` and each person's `color`), the deprecated `playhtml.users`, `window.cursors.color` and cursor color events convert colors saved as `hsl()` or `rgb()` to hex. You can pass a person's color straight to `<input type="color">`, which only accepts hex. See-through colors keep their alpha as `#rrggbbaa`. Adds a `toHexColor()` helper to `@playhtml/common`.
- ecbcb0b: Person names are now trimmed and capped at 32 characters, and a blank name clears it. This applies when you set `people.me.name` and when reading names from other people or older saved identities. Setting `people.me.color` to something that isn't a CSS color (like `"banana"` or `"inherit"`) now throws an error and keeps the old color, and a saved color that isn't valid is replaced with a new default on load. Adds `normalizePersonName` and `isValidPersonColor` helpers to `@playhtml/common`.

## 0.10.1

### Patch Changes

- 1ab8866: Less network traffic and a smaller download. `setData` on a list now sends only the items that changed, so editing one entry in a long list no longer resends the whole list or grows the room's saved history by a full copy each time. Rapid `setData` calls, such as updates on every pointer move, are batched into at most 20 messages a second; the first change still goes out right away. The build is minified with source maps, and the cursor code only downloads on pages that enable cursors, which cuts the default download from 110 KB to 65 KB gzipped.
- b619ac1: Fix the `PlayEvent.onEvent` type so listeners receive the dispatched `eventPayload` directly, matching what playhtml already passes at runtime. Typed listeners such as `onEvent: ({ emoji }: { emoji: string }) => ...` now type-check without casts.

## 0.10.0

### Minor Changes

- 35088f1: Add the element `live`, `users`, `setLive`, and `update` APIs so one renderer can combine shared state with current per-user values and identity. Existing awareness and `updateElement` names remain available as deprecated compatibility aliases.

### Patch Changes

- 74e4d35: Make `playhtml.register(elementOrId, initializer)` the recommended vanilla API for custom elements using either `updateElement` or `view`. Callers can pass an existing HTML element or register by id before the element exists. Registered initializers bind through the standard setup path without being copied onto DOM elements, while direct element-property configuration remains supported for compatibility.
- c549849: Fix a `can-grow` element leaking document-level keydown/keyup listeners when it's removed from the DOM while hovered (e.g. an SPA route change or React unmount that doesn't fire `mouseleave` first). The listeners are now cleaned up on unmount regardless of hover state.
- ad66821: Page-data channels can now update primitive roots with functional updates that return the next value.
- 75c1cce: Avoid redundant shared-data writes when incoming object and array values are unchanged, preventing unnecessary collaborative document history growth.

## 0.9.0

### Minor Changes

- ee236da: Removes internal dead code and the deprecated `additionalSetup` initializer field. Use `onMount` instead. Runtime behavior is unchanged.
- d18ccee: Add a `playhtml.users` module for durable user identity (name and color) that works whether or not cursors are enabled. `playhtml.users.me` exposes your own identity (`name`, `color`, `pid`) with setters that persist and publish to the room. `playhtml.users.getAll()` returns an array of everyone currently in the room, and `playhtml.users.onChange(callback)` subscribes to join/leave/identity changes. In React, the new `useUsers()` hook gives a reactive roster, and `usePlayerIdentity()` no longer requires `cursors: { enabled: true }`.

  Identity now lives in one place: `window.cursors.color` and `window.cursors.name` are thin delegates to `playhtml.users.me`, `window.cursors.allColors` is derived from the room's users (its undocumented setter is removed), identity changes republish to peers (previously a name or color change on a page without cursors never reached other visitors), and the browser extension's injected identity is adopted without cursors enabled. `playhtml.elementHandlers` remains available for compatibility but is deprecated; use `playhtml.getHandle(elementId, tag)` to interact with a bound element.

### Patch Changes

- d70d7c3: Mark the packages as ESM-only instead of advertising CommonJS entry points that could not load their exports. The `playhtml/leafEditor` subpath now provides declarations that type-check with NodeNext module resolution.

## 0.8.2

### Patch Changes

- cd1ebf9: Allow `can-play` elements to render from element awareness alone when `myDefaultAwareness` is paired with `updateElementAwareness`, and report incomplete initializer pairs with specific diagnostics.
- dca1704: Restrict presence player identities to public fields, strip profile-only fields from generated identities, and allow custom presence values larger than 4 KiB.
- 252acd0: Apply `can-move-bounds` only while dragging so setup preserves initial CSS layout and persisted positions instead of rewriting them from pre-insertion or client-specific geometry.

## 0.8.1

### Patch Changes

- f8bc35d: Keep can-grow hover handling from adding duplicate leave and keyboard listeners during repeated hover events.
- e76abb7: Keep PlayHTML-managed local DOM state out of `can-mirror` persistence, including inspector highlights, devtools labels, loading markers, and hover/focus attributes, so mirrored elements can still be inspected and reset without saving tool UI state.
- 44e599d: Make `can-move-bounds` clamp the full element inside its bounds by default, account for the element's starting position within the bounds container, normalize persisted out-of-bounds positions on mount, and keep fast edge drags pinned while synced position updates catch up. Explicit `min-visible` settings can still allow partial overhang when that behavior is wanted.

## 0.8.0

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

## 0.7.2

### Patch Changes

- 22dae41: Move cursor motion onto PlayHTML's realtime presence transport, add shared protocol validation for presence messages, coalesce pointer work per animation frame, adapt cursor publish rates as active room load grows, expire stale cursor positions, and keep cursor movement out of persistent shared data.
- 18d2891: Fix `can-mirror` dropping or corrupting children when an element has multiple identical children or a mix of text and element children.

  The child-list sync matched DOM nodes to stored state by value-equality, so repeated children (e.g. several identical images or list items) were deduplicated into a single entry. Removing one child then emptied the lone entry and wiped every child on connected clients. Child-list mutations now resync from the live DOM by position, preserving order and count.

  Applying remote state also reconciled children strictly by position, which threw when a position's node kind changed (e.g. a text node lining up against element state after a sibling was removed). Mismatched nodes are now replaced rather than updated in place.

  Applying remote state to an element that was emptied remotely now correctly removes its stale children, instead of leaving them in place.

- d7ffb66: `can-duplicate` and `can-duplicate-to` now accept an element id, an id with a leading `#`, or any CSS selector — the same resolution `can-move-bounds` already used. Previously `can-duplicate="#my-template"` silently failed because the value was passed straight to `getElementById`. Clone ids are now derived from the resolved template element's own id, so a selector or `#`-prefixed value still produces valid clone ids.

## 0.7.1

### Patch Changes

- 9df0417: Can-toggle elements now apply the `toggled` class when active while continuing to apply `clicked` for existing styles.

## 0.7.0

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

### Patch Changes

- a0936aa: Cache `generatePersistentPlayerIdentity()` at the module level so repeated calls return a reference-stable identity. Previously each call re-parsed localStorage, producing a new object with identical data — causing React effect deps and memo comparisons keyed on identity to invalidate on every render. Also fixes two edge cases where corrupt or locked localStorage would cause different identities to be returned across calls in the same session.

## 0.6.0

### Minor Changes

- cd467ce: Add page-level shared data and presence API
  - `playhtml.createPageData(name, default)` for named persistent data channels not tied to DOM elements
  - `playhtml.presence` for unified per-user presence with named channels, `isMe` flag, and channel-scoped `onPresenceChange`
  - Deprecate `playhtml.cursorClient` in favor of `playhtml.presence`

- 6b0964f: Add `playhtml.createPresenceRoom(name)` — creates a domain-scoped presence-only room connection. Returns a `PresenceRoom` with a `PresenceAPI` instance and a `destroy()` cleanup function. Useful for cross-page coordination like lobbies, page directories, and ambient social awareness without cursor rendering overhead.

## 0.5.0

### Minor Changes

- 09768d4: Add can-hover capability for syncing hover state across connected clients via awareness. Style with [data-playhtml-hover] instead of :hover to reflect collaborative hover state.
- 09e380f: Add cursor zones: elements can be registered as zones so that remote cursors are positioned relative to the zone element rather than using absolute viewport coordinates. This enables accurate cursor presence within scrollable containers, embedded editors, and other bounded regions. Adds `CursorZonePosition` type and `zone` field to cursor presence in common, cursor zone registry with zone-relative broadcasting and rendering in the core library, and `useCursorZone` hook with `registerCursorZone`/`unregisterCursorZone` on PlayContext in React.

### Patch Changes

- 09768d4: Fix can-mirror feedback loops and improve state syncing. Breaks infinite MutationObserver/updateElement loop by disconnecting the observer during remote state application. Moves hover and focus to awareness for ephemeral per-user syncing. Fixes boolean attribute stripping (e.g. details open). Switches to positional child matching to avoid unnecessary DOM destruction. Makes form state sync recursive for nested inputs like radio groups. Adds contenteditable support via input event child syncing. Extracts can-mirror logic into dedicated canMirror.ts file.
- 2d16755: Fix room normalization: strip www. prefix so that www.example.com and example.com resolve to the same room. Use "LOCAL" identifier for file:// protocol rooms (empty host) to make them easily identifiable for cleanup. Default cursor coordinate mode changed to absolute so cursors track document position across scroll and zoom.

## 0.4.0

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

## 0.3.1

### Patch Changes

- 8580d25: Fix move bounds.

## 0.3.0

### Minor Changes

- 60666b0: Handle shared elements. Declare a shared element via `shared` attribute, and reference it on other pages / domains via `data-source` attribute. Simple permissioning is supported for read-only and read-write.

### Patch Changes

- 325bfde: Make cursor handling reactive in react package, migrating from `getCursors` -> `cursors` in `PlayContext`.

## 0.2.1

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

## 0.2.0

### Minor Changes

- 639c9b3: Real-time cursor tracking system with proximity detection, chat, and global API
