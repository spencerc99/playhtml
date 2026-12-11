---
title: "Element initializer API"
description: "Configure data defaults, renderers, event handlers, element presence, and lifecycle callbacks."
sidebar:
  order: 3
---

The `ElementInitializer` configures a custom collaborative element. Use the same shape in three supported APIs:

1. **`playhtml.register(elementOrId, initializer)`** for one element
2. **`playhtml.define(name, initializer)`** for a reusable capability
3. **`extraCapabilities`** in `playhtml.init()` for capabilities declared during initialization

An element holds three kinds of state:

| | Who sees it | How long it lasts | Default | Write it with | Read it as |
| --- | --- | --- | --- | --- | --- |
| **data** | Everyone | Saved | `defaultData` | `setData` | `data` |
| **presence** | Everyone | Until that person leaves | `defaultPresence` | `setMyPresence` | `me.presence`, each person's `presence` in `everyone` |
| **localData** | Only you, in this tab | Until you reload | `defaultLocalData` | `setLocalData` | `localData` |

For usage examples, see [Custom elements](/docs/custom-elements/).

Directly assigning initializer fields to an element remains supported for compatibility, but is deprecated for vanilla code. See [Direct element properties](#direct-element-properties-deprecated).

## Full shape

### Callback context (`ctx`)

Passed to `update`, `view`, `onClick`, `onDrag`, and `onDragStart`:

```js
{
  data,                // shared synced state (read-only snapshot)
  localData,           // yours alone, in this tab; not synced
  everyone,            // [{ pid, name, color, isMe, presence }] for this element, including you
  me,                  // you: { pid, name, color, isMe: true, presence }
  element,             // the HTMLElement

  setData,             // (next) mutator fn or replacement object
  setLocalData,        // (next) mutator fn or replacement; re-renders view
  setMyPresence,       // (next) your new presence value, or a mutator fn like setData
  requestUpdate,       // () re-run view now; no-op without view
}
```

The older `live`, `users`, `setLive`, `awareness`, `awarenessByStableId`, `myAwareness`, and `setMyAwareness` fields remain available as compatibility aliases.

Do not call `setData`, `setLocalData`, or `setMyPresence` during a `view` render — playhtml logs an error and ignores the write. `setData` merge rules: [data best practices](/docs/advanced/data-best-practices/#updating-data-mutator-vs-replacement).

### `onMount` context

`onMount` uses getters instead of live values (the callback outlives individual renders):

```js
{
  getData,             // () => current shared data
  getLocalData,        // () => current local data
  getEveryone,         // () => everyone, with their presence on this element
  getMe,               // () => you, with your current presence at .presence
  getElement,          // () => the HTMLElement

  setData,             // same setters as ctx
  setLocalData,
  setMyPresence,
  requestUpdate,
}
```

### Initializer

Everything you can put in an initializer for `register`, `define`, or `extraCapabilities`:

```js
{
  // Starting shared state for elements that render from shared data. Must be
  // an object (or a function that returns one) — not a bare number or string.
  // Synced across the room. Must be paired with update or view.
  defaultData: { count: 0 },
  // defaultData: (element) => ({ color: element.dataset.color }),

  // Per-user, per-tab state. Never synced. Drag anchors, drafts, UI flags.
  defaultLocalData: undefined,

  // Your starting presence value for this element. Clears when you leave.
  defaultPresence: undefined,

  // --- render path: provide update OR view, not both ---

  update(ctx) {
    // ctx — see Callback context above. Write the DOM from ctx.data and ctx.everyone.
    // Do not call ctx.setData here — it loops.
  },

  view(ctx) {
    // ctx — see Callback context above. Return a lit-html template.
    // Mutually exclusive with update, onClick, onDrag, onDragStart.
    // Drive ctx.setData from @click handlers, not during render.
  },

  // --- event handlers (not allowed with view; register/define throw) ---

  onClick(e, ctx) {},       // e: MouseEvent; ctx — Callback context
  onDragStart(e, ctx) {},   // e: MouseEvent | TouchEvent, once at drag start
  onDrag(e, ctx) {},         // e: MouseEvent | TouchEvent, each move until release

  onMount(ctx) {
    // ctx — see onMount context above (getters, not live values).
    // May fire before the room's first sync. For presence or page data:
    //   playhtml.ready.then(() => { ... });
    return () => {}; // cleanup on unmount
  },

  // Modifier + click resets to defaultData for everyone. Built-ins use "shiftKey".
  resetShortcut: "shiftKey", // "ctrlKey" | "altKey" | "shiftKey" | "metaKey"

  // For define / extraCapabilities: return false to skip this element.
  isValidElementForTag(element) { return true; },
}
```

---

## `defaultData`

Starting shared state for new elements. Required unless the element only uses `defaultPresence`. Must be an **object** (or a function that returns one), not a bare primitive like `0` or `""`; `register` and `define` throw on a primitive.

```js
const initializer = {
  defaultData: { count: 0 },
};

// Or derive from the element:
const derivedInitializer = {
  defaultData: (element) => ({ color: element.dataset.color ?? "yellow" }),
};
```

---

## `defaultLocalData`

Per-user, per-tab state that is **not** synced. Use for drag anchors, hover flags, or UI that only the local client needs.

```js
const initializer = {
  defaultLocalData: { draft: "" },
};
```

---

## `defaultPresence`

Your starting [presence](/docs/data/presence/#element-presence) value for this element. It clears when you leave. Everyone sees it on your entry in `everyone`, and you read it back as `me.presence`. `setMyPresence` sets your value: pass the whole value, or a function that edits a copy of it.

```js
const initializer = {
  defaultPresence: { ready: false },
  onClick: (_event, { setMyPresence }) => {
    setMyPresence((presence) => {
      presence.ready = !presence.ready;
    });
  },
};
```

---

## `update`

Imperative update path. playhtml calls it on mount and whenever shared `data` or anyone's presence on this element changes. Write the DOM from `ctx.data`, `ctx.everyone`, and `ctx.me`.

Mutually exclusive with `view`. Do not call `setData` inside `update` — that creates a write loop. See [data best practices](/docs/advanced/data-best-practices/#7-never-write-shared-data-from-code-that-re-runs-when-that-data-changes).

```js
const initializer = {
  update: ({ element, data, everyone }) => {
    element.textContent = String(data.count);
    element.dataset.viewers = String(everyone.length);
  },
};
```

---

## `view`

**Experimental.** Declarative update path. Return a [lit-html](https://lit.dev/) template; playhtml patches the DOM when state changes.

Mutually exclusive with `update`, `onClick`, `onDrag`, and `onDragStart` — put events in the template (`@click`, etc.).

See [Registration API](/docs/reference/view-api/) for `register`, `define`, helpers, and handle methods.

---

## Deprecated compatibility names

`updateElement`, `updateElementAwareness`, `live`, `myDefaultAwareness`, `users`, `setLive`, `getLive`, `getUsers`, `awareness`, `awarenessByStableId`, `myAwareness`, `setMyAwareness`, and `getAwareness` remain available for existing elements. New code should use `update`, `defaultPresence`, `everyone`, `me`, `setMyPresence`, `getEveryone`, and `getMe`. Supplying both names from an alias pair, such as `update` and `updateElement`, is an error.

---

## `onClick`

Fired on click. Ignored when the element uses `view`.

```js
const initializer = {
  onClick: (_event, { setData }) => {
    setData((data) => {
      data.count += 1;
    });
  },
};
```

---

## `onDrag` and `onDragStart`

Drag handlers for mouse and touch. `onDragStart` runs once when the drag begins; `onDrag` runs on each move until release. Ignored when the element uses `view`.

Built-in capabilities like `can-move` and `can-spin` use these internally.

---

## `onMount`

Runs once when the element is wired up. Use for listeners, timers, or `requestAnimationFrame` loops tied to this element.

Return a cleanup function when the element is removed.

**`onMount` vs `playhtml.ready`:** `onMount` fires when this element's handler attaches — that can happen before the room's first sync finishes. `data` may still be `defaultData` until sync lands. Use `onMount` alone for element-scoped setup (listeners, animation loops). Wait on `playhtml.ready` inside `onMount` when you need room-wide state that only exists after sync (presence, `createPageData`, reading final server data):

```js
const initializer = {
  onMount: ({ getData, setData }) => {
    let cancelled = false;

    playhtml.ready.then(() => {
      if (cancelled) return;
      const viewers = playhtml.people.everyone.length;
      setData((data) => {
        data.viewerCount = viewers;
      });
    });

    return () => {
      cancelled = true;
    };
  },
};
```

For a clock-driven `view`, `requestAnimationFrame` in `onMount` is enough — you do not need `playhtml.ready`:

```js
const initializer = {
  onMount: ({ getData, requestUpdate }) => {
    let raf;
    const tick = () => {
      if (getData().running) requestUpdate();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  },
};
```

---

## `resetShortcut`

When set, a click with that modifier held resets the element to `defaultData` for everyone in the room.

Built-in capabilities use `"shiftKey"`. Custom elements opt in the same way:

```js
const initializer = {
  resetShortcut: "shiftKey",
};
```

---

## `isValidElementForTag`

Gate which DOM elements a reusable capability (`define` / `extraCapabilities`) applies to. Return `false` to skip an element that carries the attribute but should not bind (for example, when a referenced template is missing).

---

## Registering an initializer

Pass the initializer to `playhtml.register`. The element needs a stable, unique `id`; the `can-play` attribute is optional because `register` supplies the custom capability.

```html
<div id="counter"></div>

<script type="module">
  import { playhtml } from "https://cdn.jsdelivr.net/npm/playhtml";

  playhtml.register("counter", {
    defaultData: { count: 0 },
    onClick: (_event, { setData }) => {
      setData((data) => {
        data.count += 1;
      });
    },
    update: ({ element, data }) => {
      element.textContent = String(data.count);
    },
  });

  playhtml.init();
</script>
```

`register` can run before or after `playhtml.init()`, and before or after the element exists. It binds when both the registration and element are available.

When the same element also has a built-in capability such as `can-move`, each capability keeps its own data and behavior.

## Direct element properties (deprecated)

Direct assignments such as `element.defaultData = …` and `element.updateElement = …` remain supported so existing sites and React integrations keep working. Do not use them in new vanilla code. Move every initializer field into the object passed to `register`.

The compatibility path reads these keys from the element: `defaultData`, `defaultLocalData`, `defaultPresence`, `live`, `myDefaultAwareness`, `update`, `updateElement`, `view`, `updateElementAwareness`, `onClick`, `onDrag`, `onDragStart`, `onMount`, `resetShortcut`, and `isValidElementForTag`.

If existing code assigns those properties and calls `setupPlayElement(element)`, replace both steps with `register(element, initializer)`. `setupPlayElement` remains supported for dynamically added built-in and defined capabilities.

---

## Validation

At registration time, playhtml checks:

- A renderer exists: `update` or `view`, and not both (nor both `update` and `updateElement`)
- The renderer has a starting value: `defaultData`, `defaultPresence`, or both
- `defaultData`, when set, is an object or a function, and `defaultPresence` is paired with `update` / `view`
- Only one of `defaultPresence`, `live`, and `myDefaultAwareness` is set
- `view` is not combined with `onClick` / `onDrag` / `onDragStart`

`register`, `define`, and `init({ extraCapabilities })` throw an error that names the problem. The [deprecated direct-property path](#direct-element-properties-deprecated) doesn't throw: an element with missing or invalid properties is skipped with a console error, and event handlers set alongside `view` are dropped with a console error.
