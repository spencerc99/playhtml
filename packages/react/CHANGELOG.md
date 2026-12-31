# Change Log

## 3.2.2

### Patch Changes

- 09b6d90: React elements keep syncing when ids move between components, and shared text fields, child refs, and the `toggled` class are no longer disturbed by re-renders.
- 09b6d90: `playhtml` and `@playhtml/react` can be imported and rendered on a server again, so Next.js apps build.
- Updated dependencies [6deee18]
- Updated dependencies [3058bc1]
- Updated dependencies [6deee18]
- Updated dependencies [b10534a]
- Updated dependencies [840f853]
- Updated dependencies [840f853]
- Updated dependencies [840f853]
- Updated dependencies [d1b33a0]
- Updated dependencies [aaf6649]
- Updated dependencies [b9084dd]
- Updated dependencies [09b6d90]
- Updated dependencies [aaf6649]
- Updated dependencies [16cd238]
- Updated dependencies [44f2e36]
  - playhtml@2.17.2

## 3.2.1

### Patch Changes

- 31cfa2e: `configureCursors` from `usePlayContext()` now works when called before cursors finish loading, such as from a `useEffect` on mount. The options are saved and applied once cursors load, and again whenever the page moves to another room. `configureCursors` also keeps the same identity across renders, so it is safe to list in effect dependencies.
- Updated dependencies [f67d15d]
- Updated dependencies [87ae243]
- Updated dependencies [87ae243]
- Updated dependencies [895542c]
- Updated dependencies [b9f450a]
  - playhtml@2.17.1

## 3.2.0

### Minor Changes

- aaba74d: Removed the `debounceMs` element option and `setDataDebounced`, which never had any effect; delete them from your code if TypeScript flags them.

### Patch Changes

- 721e38a: Installing `@playhtml/react` no longer pulls in its own copy of React. It uses the `react` and `react-dom` already in your app, so you no longer risk two copies of React and "Invalid hook call" errors. The supported range is now React 18.2 and up (including React 19), which matches what the package already needed: it uses `useId`, which React 16 and 17 do not have.
- Updated dependencies [cc47b96]
- Updated dependencies [433b275]
- Updated dependencies [0158f72]
- Updated dependencies [597445b]
- Updated dependencies [ca14850]
- Updated dependencies [9c31f89]
- Updated dependencies [1879b6e]
- Updated dependencies [aaba74d]
- Updated dependencies [a8fb827]
- Updated dependencies [1ee1b8b]
- Updated dependencies [10044b9]
- Updated dependencies [aaba74d]
  - playhtml@2.17.0

## 3.1.0

### Minor Changes

- cfa607a: Adds `playhtml.people`, one place to see who's here and what they're doing. `playhtml.people.everyone` is everyone on the page (including you) as `Person` objects, `{ pid, name, color, isMe, presence }`. `people.me` is you: set `me.name` or `me.color` to save and show a new name or color. `people.setMyPresence(key, value)` sets one key of your page presence (`null` clears it), and `people.onChange(keys?, callback)` calls back now and when people join, leave, change their name or color, or change the watched presence keys. Cursor moves are skipped unless you pass `"cursor"`, and each person's cursor is at `person.presence.cursor`. Presence rooms expose the same API at `room.people`.

  Elements use the same names. Give an element a `defaultPresence`, then read `everyone` and `me` and call `setMyPresence(value)` (or a mutator, like `setData`) in its callbacks. Handles add `everyone`, `me`, `setMyPresence()`, and `onEveryoneChange(keys?, callback)`, which works before the element exists. In React, `usePeople(keys?)` returns `{ everyone, me, setMyPresence }`, the same object is on `usePlayContext().people`, and `withSharedState` / `<CanPlayElement>` take `defaultPresence` and pass `everyone`, `me`, and `setMyPresence` to render.

  Presence views and the presence objects passed to `shouldRenderCursor` / `getCursorStyle` now include `user` (`{ pid, name, color, isMe }`), and `onProximityEntered` receives it as a fourth argument. `user`, `playerIdentity`, `cursor`, and `isMe` are reserved presence keys. The earlier names keep working as deprecated aliases: `playhtml.users`, the `User` type, `playhtml.presence`, `room.presence`, `useUsers`, `usePresence`, `useCursorPresences`, `usePlayerIdentity`, `getMyPlayerIdentity`, `playerIdentity` on views, and the element `live` / `users` / `setLive` and awareness names. Nothing about stored or synced data changes.

### Patch Changes

- e82fb56: `playhtml.isLoading` and `playhtml.ready` now follow room switches. When client-side navigation moves to a different room (or the server resets the room), `isLoading` turns `true` and `ready` becomes a new promise until the new room has synced, instead of reporting the old room as ready while the new one is still loading. playhtml also dispatches a `playhtml:loading-change` event on `document` whenever `isLoading` flips. In React, `usePlayContext().isLoading` follows the same switch.

  This also fixes loading styles that never applied: `loading-behavior="hidden"`, `loading-behavior="animate"` on custom elements, and `loading-style="pulse"` / `"breathing"` now take effect while an element loads. Setting `loading-style` or `loading-class` on a custom element (`can-play`, `withSharedState`) now turns its loading treatment on; before, custom elements ignored them unless `loading-behavior` was also set.

- Updated dependencies [3c3fe69]
- Updated dependencies [aae4796]
- Updated dependencies [e82fb56]
- Updated dependencies [cfa607a]
- Updated dependencies [ecbcb0b]
  - playhtml@2.16.0

## 3.0.0

### Major Changes

- 4b3be52: React `defaultData`, `live`, and `myDefaultAwareness` now accept values only. DOM-dependent callbacks are rejected with a migration message, so child render functions receive supplied defaults on their first render. Replace `defaultData={element => ...}` with a value computed from React props, or use `withSharedState(props => ({ defaultData: ... }), render)`. The vanilla element API still supports DOM-dependent default functions.

### Minor Changes

- 35088f1: Add the element `live`, `users`, `setLive`, and `update` APIs so one renderer can combine shared state with current per-user values and identity. Existing awareness and `updateElement` names remain available as deprecated compatibility aliases.

### Patch Changes

- bddcd97: Register newly mounted interactive elements before the browser can receive input so they respond immediately without requiring a refresh.
- 68aa385: Fix function-form `defaultData`/`myDefaultAwareness` (e.g. `(el) => ({ text: el.id })`) being resolved against `null` during the initial render instead of the real element, crashing on mount. It now resolves once the element is attached.
- 262d360: Fix `usePresence().myIdentity` freezing at sync completion and never reflecting a later identity change (e.g. the "we were online" extension injecting identity post-sync). It now updates reactively, mirroring `usePlayerIdentity`.
- ad66821: Page-data channels can now update primitive roots with functional updates that return the next value.
- 732acd2: Stop cursor-presence updates from re-rendering every playhtml component on the page. PlayProvider no longer stores live cursor positions in context state (the context value is now memoized and the presence map keeps a stable identity; reactive consumers use the useCursorPresences hook, which is unchanged), and usePlayerIdentity only re-renders its consumers when the identity actually changes rather than on every presence tick. On a room with ~3,000 elements this reduced renders during a one-second drag from ~340,000 to just the elements whose data changed.
- Updated dependencies [35088f1]
- Updated dependencies [9f3e2c3]
- Updated dependencies [74e4d35]
- Updated dependencies [db2f919]
- Updated dependencies [8301126]
- Updated dependencies [ad66821]
- Updated dependencies [23e3b32]
- Updated dependencies [6c0a07e]
- Updated dependencies [9c4cbed]
- Updated dependencies [6c0a07e]
- Updated dependencies [fb24e9b]
  - playhtml@2.15.0

## 2.1.0

### Minor Changes

- ee236da: Removes internal dead code and the deprecated `additionalSetup` initializer field. Use `onMount` instead. Runtime behavior is unchanged.
- d18ccee: Add a `playhtml.users` module for durable user identity (name and color) that works whether or not cursors are enabled. `playhtml.users.me` exposes your own identity (`name`, `color`, `pid`) with setters that persist and publish to the room. `playhtml.users.getAll()` returns an array of everyone currently in the room, and `playhtml.users.onChange(callback)` subscribes to join/leave/identity changes. In React, the new `useUsers()` hook gives a reactive roster, and `usePlayerIdentity()` no longer requires `cursors: { enabled: true }`.

  Identity now lives in one place: `window.cursors.color` and `window.cursors.name` are thin delegates to `playhtml.users.me`, `window.cursors.allColors` is derived from the room's users (its undocumented setter is removed), identity changes republish to peers (previously a name or color change on a page without cursors never reached other visitors), and the browser extension's injected identity is adopted without cursors enabled. `playhtml.elementHandlers` remains available for compatibility but is deprecated; use `playhtml.getHandle(elementId, tag)` to interact with a bound element.

### Patch Changes

- 5cdd890: Prevent React elements from writing through another element's handler. React now rebinds elements when their ID, data source, capability, or shared permission changes.
- d70d7c3: Mark the packages as ESM-only instead of advertising CommonJS entry points that could not load their exports. The `playhtml/leafEditor` subpath now provides declarations that type-check with NodeNext module resolution.
- 2548f3d: Keep `usePresenceRoom()` returning `null` instead of throwing when React renders ahead of PlayHTML readiness during navigation or provider remount timing.
- e458d95: Correct `usePresence` types so the channel name and payload match the returned
  presence view. Pass the channel literal first and the payload second, such as
  `usePresence<"status", StatusPresence>("status")`. Channel values are available
  under their channel key, while `setMyPresence` continues to accept the channel
  payload.
- Updated dependencies [ee236da]
- Updated dependencies [90e703d]
- Updated dependencies [d70d7c3]
- Updated dependencies [90e703d]
- Updated dependencies [d18ccee]
  - playhtml@2.14.0

## 2.0.2

### Patch Changes

- cd1ebf9: Allow `can-play` elements to render from element awareness alone when `myDefaultAwareness` is paired with `updateElementAwareness`, and report incomplete initializer pairs with specific diagnostics.
- 5a32af7: Make `CanToggleElement` apply its `readOnly` prop so read-only shared toggles cannot write data, and activate React event callbacks added after rerenders.
- Updated dependencies [cd1ebf9]
- Updated dependencies [7c1bdda]
- Updated dependencies [5a32af7]
- Updated dependencies [b3f20bb]
- Updated dependencies [4a1711c]
- Updated dependencies [dca1704]
- Updated dependencies [252acd0]
- Updated dependencies [1f8cf34]
- Updated dependencies [c5083b7]
  - playhtml@2.13.2

## 2.0.1

### Patch Changes

- b3568ab: Keep element awareness scoped to the page room, preserve existing local awareness when handlers bind, and clear element awareness snapshots when peers leave so callbacks and views stop seeing stale ephemeral user state. Keep the React package test harness aligned with the configured initialization path.
- 44e599d: Make `can-move-bounds` clamp the full element inside its bounds by default, account for the element's starting position within the bounds container, normalize persisted out-of-bounds positions on mount, and keep fast edge drags pinned while synced position updates catch up. Explicit `min-visible` settings can still allow partial overhang when that behavior is wanted.
- Updated dependencies [f8bc35d]
- Updated dependencies [e76abb7]
- Updated dependencies [b3568ab]
- Updated dependencies [ca1ebee]
- Updated dependencies [44e599d]
  - playhtml@2.13.0

## 2.0.0

### Patch Changes

- d5b2df3: Fix `useCursorZone` so cleanup unregisters the originally registered zone id and option changes re-register the zone.
- 94ce0f3: Make `withSharedState` use its configured `id` when a rendered child also provides a different DOM id, clean up changed id bindings, and report id conflicts without repeated or misleading warnings.
- Updated dependencies [081cc95]
- Updated dependencies [d0a0bbc]
- Updated dependencies [c42588c]
- Updated dependencies [b56ebd7]
- Updated dependencies [fb2b6d5]
  - playhtml@2.12.0

## 1.0.1

### Patch Changes

- 95ace2b: Keep the React bindings connected to the app-provided playhtml runtime so package managers do not install a separate nested playhtml client for React wrappers, and expose the shared React-facing API through playhtml so React consumers only depend on one compatibility boundary.
- Updated dependencies [95ace2b]
  - playhtml@2.11.2

## 1.0.0

### Patch Changes

- 9eb15ee: Fix `CanDuplicateElement` so it actually clones. It previously registered under
  `can-play` and never set the `can-duplicate` attribute, so the capability's
  `onClick` had no template id to build clone ids from and no clone was ever
  inserted. The component now stamps both `can-duplicate` (pointing at the
  `elementToDuplicate` element's id) and `can-duplicate-to` (the `canDuplicateTo`
  container's id) as real DOM attributes, gives the trigger a stable id so its
  handler isn't re-keyed on every render, and lets the built-in capability handle
  the duplication. Clones now appear on click, persist across reloads, and sync
  across tabs.

  Also fix an infinite render loop in `CanPlayElement`: it pushed every synced
  value into React state unconditionally, but capability data can arrive as a
  fresh reference for unchanged data (e.g. a Yjs collection snapshot), so React
  never bailed and the setup effect re-ran forever. Synced state is now compared
  by value and only applied when it actually changed, which is what made
  `CanDuplicateElement`'s array data loop.

- 5e42df6: `CanHoverElement` now delegates to the built-in `can-hover` capability, so it sets the `[data-playhtml-hover]` attribute on its child while anyone is hovering — matching the vanilla `can-hover` behavior. Previously it toggled a `hovering` class with a separate, divergent implementation.

  If you styled the React component's hover effect via `.hovering`, switch your CSS to target `[data-playhtml-hover]` instead. This also brings the component's awareness shape in line with the capability and makes hover sync work consistently with `can-mirror`. `CanHoverElement` additionally now accepts the shared `dataSource`, `shared`, and `standalone` props like the other capability components.

  Also drops the now-unused `classnames` runtime dependency.

- Updated dependencies [60ccf22]
- Updated dependencies [8b0e546]
- Updated dependencies [60ccf22]
- Updated dependencies [9df0417]
  - playhtml@2.11.0
  - @playhtml/common@0.7.1

## 0.12.0

### Minor Changes

- 3414751: Add `usePlayerIdentity()` hook, which returns the local player's `{ color, pid, name }` from the playhtml context. Values update reactively, including when an external source (such as the "we were online" extension) injects identity via the `playhtml:configure-identity` event. Requires `PlayProvider` with cursors enabled.

### Patch Changes

- 10d5683: Fix local element cleanup and React registration stability so remounted playhtml elements can register replacement handlers without keeping stale drag state.
- Updated dependencies [3414751]
- Updated dependencies [0a155a3]
- Updated dependencies [10d5683]
- Updated dependencies [7f6e3de]
- Updated dependencies [9f33c3c]
- Updated dependencies [251b41d]
  - playhtml@2.10.1

## 0.11.0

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

- a0936aa: Add `usePresence`, `usePageData`, and `usePresenceRoom` hooks that are safe to call before playhtml has finished initializing. They return empty/default values and no-op setters until sync completes, then wire up automatically — no `hasSynced` guards needed at call sites.

  Also adds `isLoading` to `PlayContext` as the preferred way to check init state. `hasSynced` is still present (inverse semantics) but deprecated.

- 234d732: SPA navigation compatibility. playhtml now detects client-side navigation (Astro ViewTransitions, React Router, Next.js, htmx boost, Turbo) via the browser's Navigation API and `popstate`, rebuilding rooms and rescanning the DOM as URLs change.

  New public API:
  - `playhtml.handleNavigation()` — manual trigger for routers that bypass both Navigation API and `popstate`.
  - `CursorOptions.container` accepts `HTMLElement | string | (() => HTMLElement | null)` — cursor DOM and styles mount inside this element, so marking it with `transition:persist` (or equivalent) keeps cursors across body-swaps.
  - `<PlayProvider>` accepts a `pathname` prop that calls `playhtml.handleNavigation()` when it changes, and a `RefObject` for `cursors.container`.
  - `playhtml:navigated` CustomEvent fires on `document` after each navigation, with `detail.room`.

  See https://playhtml.fun/docs/advanced/navigation/ for framework-specific usage.

### Patch Changes

- 4803cc5: Add `playhtml.ready` and `playhtml.isLoading` as public lifecycle signals. Concurrent `playhtml.init()` calls now share the same readiness promise, so multiple React roots can safely mount providers without one root marking itself ready before the singleton has finished syncing.

  `<PlayProvider>` still bootstraps playhtml when rendered with or without `initOptions`, preserving the existing bare-provider behavior while using the shared readiness signal for React context loading state.

- Updated dependencies [278e7d2]
- Updated dependencies [c8d1f9b]
- Updated dependencies [a0936aa]
- Updated dependencies [07747ee]
- Updated dependencies [4803cc5]
- Updated dependencies [43d1353]
- Updated dependencies [234d732]
  - playhtml@2.10.0
  - @playhtml/common@0.7.0

## 0.10.1

### Patch Changes

- 8d34468: Fix React can-\* elements (CanMove, CanSpin, CanGrow, CanToggle) not applying visual updates. The built-in capability's updateElement (which applies CSS transforms, class toggles, etc.) was being overwritten by the React state updater instead of composed with it.
- Updated dependencies [bdfa16f]
- Updated dependencies [cd467ce]
- Updated dependencies [6b0964f]
  - playhtml@2.9.0
  - @playhtml/common@0.6.0

## 0.10.0

### Minor Changes

- 09e380f: Add cursor zones: elements can be registered as zones so that remote cursors are positioned relative to the zone element rather than using absolute viewport coordinates. This enables accurate cursor presence within scrollable containers, embedded editors, and other bounded regions. Adds `CursorZonePosition` type and `zone` field to cursor presence in common, cursor zone registry with zone-relative broadcasting and rendering in the core library, and `useCursorZone` hook with `registerCursorZone`/`unregisterCursorZone` on PlayContext in React.

### Patch Changes

- b7fc2e6: Fix built-in tag types (can-move, can-spin, etc.) ignoring custom properties set via withSharedState. Previously, only can-play elements read custom defaultData, onDrag, and other overrides from the DOM element. Now built-in tag initializers are merged with any custom properties, allowing withSharedState users to override defaultData and handlers for built-in capabilities. Also fix React setData/setMyAwareness callbacks to look up element handlers by actual tag instead of hardcoding can-play.
- Updated dependencies [b7fc2e6]
- Updated dependencies [09768d4]
- Updated dependencies [09768d4]
- Updated dependencies [09e380f]
- Updated dependencies [2d16755]
  - playhtml@2.8.0
  - @playhtml/common@0.5.0

## 0.9.0

### Minor Changes

- 90fa88a: Add cursor animation API: `triggerCursorAnimation(stableId, animationClass, durationMs)` applies a CSS class to a cursor element for a given duration. Includes self-cursor support via a temporary ghost cursor element, animation stacking prevention, and guards to prevent position/visibility updates from interfering with active animations. Also improves coordinate conversion to account for browser zoom via visualViewport.

### Patch Changes

- Updated dependencies [90fa88a]
  - playhtml@2.7.0

## 0.8.0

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
- Updated dependencies [7cc91bd]
  - playhtml@2.6.0
  - @playhtml/common@0.4.0

## 0.7.0

### Minor Changes

- 60666b0: Handle shared elements. Declare a shared element via `shared` attribute, and reference it on other pages / domains via `data-source` attribute. Simple permissioning is supported for read-only and read-write.

### Patch Changes

- 325bfde: Make cursor handling reactive in react package, migrating from `getCursors` -> `cursors` in `PlayContext`.
- Updated dependencies [325bfde]
- Updated dependencies [60666b0]
  - playhtml@2.5.0
  - @playhtml/common@0.3.0

## 0.6.1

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

- Updated dependencies [162cfe9]
- Updated dependencies [09298ae]
  - @playhtml/common@0.2.1
  - playhtml@2.4.1

## 0.6.0

### Minor Changes

- 335af8b: Add dynamic cursor configuration API, fix visibility threshold, and add custom cursor renderer.
- 335af8b: Add `getMyPlayerIdentity` method to PlayContext for accessing current user's color and name information from the cursor system

### Patch Changes

- aa19771: Fix JSX component type error in withSharedState. Changed component return type from ReactElement to ReactNode and withSharedState return type to React.ComponentType for proper JSX compatibility.
- Updated dependencies [335af8b]
  - playhtml@2.4.0

## 0.5.2

### Patch Changes

- Updated dependencies [639c9b3]
  - playhtml@2.3.0
  - @playhtml/common@0.2.0

The format is based on Keep a Changelog and this project adheres to Semantic Versioning.

## 0.5.1 - 2025-08-25

### Added

- `LoadingOptions` interface for configuring loading states in React components
- New `usePlayContext` hook to easily access PlayContext

### Changed

- Updated to playhtml 2.2.1 with improved loading state support

## 0.5.0 - 2025-08-19

### Added

- Enhanced mutator form support for `setData`: `setData(draft => { ... })` now fully supported with improved CRDT collaboration
- Inherited SyncedStore-backed nested CRDT support from playhtml core for automatic conflict resolution

### Changed

- Updated to playhtml 2.2.0 with improved CRDT array operations
- Updated to @playhtml/common 0.1.0 with enhanced type definitions

## 0.4.1 - 2025-04-14

### Breaking Changes

- **REMOVED API** Completely removed the deprecated `withPlay` function. Use `withSharedState` instead (see migration guide in 0.3.1 release notes below).

### Enhancements

- **ENHANCEMENT** Added support for React 19
- Updated peerDependencies to include React 19
- Updated TypeScript definitions to support React 19
- Improvements to provider detection & handling island architectures like Astro
  - Added standalone mode functionality to eliminate the requirement for a PlayProvider wrapper
  - Enhanced provider detection with clearer error messages when a provider is missing

## 0.3.1 - 2024-02-17

- **NEW API** Replaced the main api `withPlay` with `withSharedState` to make it more functionally clear what it does. This new API also is much cleaner because it removes the need to curry the function. The old `withPlay` API is still available for backwards compatibility but will be removed in the next major version. See some examples below for the comparison:

**old api**

```tsx
export const ToggleSquare = withPlay<Props>()(
  { defaultData: { on: false } },
  ({ data, setData, ...props }) => {
    return (
      <div
        style={{
          width: "200px",
          height: "200px",
          ...(data.on ? { background: "green" } : { background: "red" }),
        }}
        onClick={() => setData({ on: !data.on })}
      />
    );
  },
);
```

**new api**

```tsx
export const ToggleSquare = withSharedState(
  { defaultData: { on: false } },
  ({ data, setData }, props: Props) => {
    return (
      <div
        style={{
          width: "200px",
          height: "200px",
          ...(data.on ? { background: "green" } : { background: "red" }),
        }}
        onClick={() => setData({ on: !data.on })}
      />
    );
  },
);
```

## 0.2.0 - 2024-01-27

- **NEW FEATURE** Added eventing support for imperative logic like showing confetti whenever someone clicks a button which don't depend on a reacting to a data value changing. See the README under "eventing" for more details on how to set this up.`

## 0.1.0

- works with more complex state
- allows for setting data inside your render function
- passes ref into render function for accessing the component information / imperatively acting on it
- handles passing in fragments and multiple children into render function
- works with Next.JS and examples

## 0.0.12 - 2023-09-11

- works when changing props

## 0.0.11 - 2023-09-11

- ok confirmed working now and handles unmount

## 0.0.2 - 2023-09-07

- basic react support!
