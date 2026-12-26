// ABOUTME: Defines CanPlayElement and withSharedState, the core React bindings.
// ABOUTME: Registers can-play elements and keeps their shared state in sync.
import * as React from "react";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ElementAwarenessEventHandlerData,
  ElementInitializer,
  ElementPerson,
  Person,
  TagType,
  elementHandlers,
  getIdForElement,
} from "playhtml";
import playhtml from "./playhtml-singleton";
import {
  cloneThroughFragments,
  getCurrentElementHandler,
  isEditingText,
  isReactFragment,
  requireDefaultValue,
} from "./utils";
import type {
  ReactElementInitializer,
  ReactElementEventHandlerData,
} from "./utils";
import { PlayContext } from "./PlayProvider";

// Set by playhtml on every element it has set up.
const PLAY_ELEMENT_CLASS = "__playhtml-element";

const useElementRegistrationEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

// Structural equality used to decide whether a sync actually changed React
// state. Capability data can arrive as a fresh object/array reference on every
// sync (e.g. a Yjs collection snapshot for can-duplicate), so a reference check
// would mark every sync as a change and drive an infinite render loop. Compare
// by value instead and bail when nothing changed.
function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => isDeepEqual(item, b[i]));
  }
  // Maps have no enumerable own keys, so the Object.keys path below would treat
  // any two Maps as equal and drop real updates (e.g. awarenessByStableId).
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) {
      return false;
    }
    for (const [key, value] of a) {
      if (!b.has(key) || !isDeepEqual(value, b.get(key))) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a as Record<string, unknown>);
  const bKeys = Object.keys(b as Record<string, unknown>);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      isDeepEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ),
  );
}

// Loading configuration options for React components
export interface LoadingOptions {
  behavior?: "auto" | "hidden" | "animate" | "none";
  customClass?: string;
  style?: "breathing" | "pulse" | "fade" | "none";
}

// Shared binding props for both generic and tag-specific React elements
export type WithPlayOptionalProps = {
  dataSource?: string;
  shared?: boolean | string;
  dataSourceReadOnly?: boolean;
  standalone?: boolean;
  loading?: LoadingOptions;
};

export type WithPlayProps<T, V> =
  | (Omit<ReactElementInitializer<T, V>, "children"> & WithPlayOptionalProps)
  | (Omit<ReactElementInitializer<T, V>, "defaultData" | "children"> & {
      tagInfo?: Partial<{ [k in TagType]: string }> | TagType[];
      defaultData: undefined;
    } & WithPlayOptionalProps);

export type CanPlayProps<T extends object, V = any> =
  | (ReactElementInitializer<T, V> & WithPlayOptionalProps)
  | (Omit<ReactElementInitializer<T, V>, "defaultData"> & {
      tagInfo?: Partial<{ [k in TagType]: string }> | TagType[];
      defaultData: undefined;
    } & WithPlayOptionalProps);

type ElementBinding = {
  effectiveId: string;
  domId: string;
  dataSource: string | null;
  shared: string | null;
  tags: string;
};

function getDataSourceElementId(dataSource?: string): string | undefined {
  if (!dataSource) return undefined;
  const [, elementId] = dataSource.split("#");
  return elementId || undefined;
}

function getElementBinding(
  element: HTMLElement,
  tags: string[],
): ElementBinding | undefined {
  const effectiveId = getIdForElement(element);
  if (!effectiveId) return undefined;

  return {
    effectiveId,
    domId: element.id,
    dataSource: element.getAttribute("data-source"),
    shared: element.getAttribute("shared"),
    tags: [...tags].sort().join(" "),
  };
}

function isSameElementBinding(
  first: ElementBinding,
  second: ElementBinding,
): boolean {
  return (
    first.effectiveId === second.effectiveId &&
    first.dataSource === second.dataSource &&
    first.shared === second.shared &&
    first.tags === second.tags
  );
}

function withElementBinding(
  element: HTMLElement,
  binding: ElementBinding,
  callback: () => void,
) {
  const currentId = element.id;
  const currentDataSource = element.getAttribute("data-source");
  const currentShared = element.getAttribute("shared");

  // Core can assign the DOM ID after React captures the binding.
  element.id = binding.domId || currentId;
  if (binding.dataSource === null) {
    element.removeAttribute("data-source");
  } else {
    element.setAttribute("data-source", binding.dataSource);
  }
  if (binding.shared === null) {
    element.removeAttribute("shared");
  } else {
    element.setAttribute("shared", binding.shared);
  }

  try {
    callback();
  } finally {
    element.id = currentId;
    if (currentDataSource === null) {
      element.removeAttribute("data-source");
    } else {
      element.setAttribute("data-source", currentDataSource);
    }
    if (currentShared === null) {
      element.removeAttribute("shared");
    } else {
      element.setAttribute("shared", currentShared);
    }
  }
}

/**
 * React rewrites the whole class attribute when `className` changes, which
 * drops classes a capability added (such as `toggled`). Render the capability
 * again when that happens; core's own marker class shows that it did.
 */
function restoreCapabilityClasses(element: HTMLElement, tags: string[]) {
  if (element.classList.contains(PLAY_ELEMENT_CLASS)) return;
  const elementId = getIdForElement(element);
  if (!elementId) return;
  for (const tag of tags) {
    const handler = getCurrentElementHandler(tag, elementId);
    if (handler?.element !== element) continue;
    element.classList.add(PLAY_ELEMENT_CLASS);
    handler.render();
  }
}

// TODO: make the mapping to for TagType -> ReactElementInitializer
// TODO: semantically, it should not be `can-play` for all of the pre-defined ones..
export function CanPlayElement<T extends object, V = any>({
  children,
  id,
  standalone = false,
  loading,
  ...restProps
}: CanPlayProps<T, V>) {
  const playContext = useContext(PlayContext);

  if (playContext.isProviderMissing && !standalone) {
    console.error(
      `[@playhtml/react] No PlayProvider found in the component tree. Make sure to wrap your app with <PlayProvider>.
      Without a PlayProvider, playhtml components won't work correctly.

      Add this to your app:

      import { PlayProvider } from "@playhtml/react";

      function App() {
        return (
          <PlayProvider>
            {/* your app content */}
          </PlayProvider>
        );
      }

      Alternatively, you can use the 'standalone' prop on individual components
      `,
    );
  }

  // Ensure playhtml is running when this component is used outside a
  // PlayProvider. This is purely "ensure running" — it passes NO options, so it
  // never competes with config the page declared elsewhere (e.g. a global
  // playhtml.configure({ cursors }) in a <head> script). If playhtml is already
  // started, init() is a no-op that resolves to the existing readiness. The
  // element itself is registered separately via setupPlayElement below, which
  // is what actually wires it up regardless of who started playhtml.
  useEffect(() => {
    if (standalone && playContext.isProviderMissing) {
      playhtml
        .init()
        .catch((err) =>
          console.error("Error initializing playhtml in standalone mode:", err),
        );
    }
  }, [standalone, playContext.isProviderMissing]);

  const { tagInfo = { "can-play": "" }, ...elementProps } = {
    tagInfo: undefined,
    ...restProps,
  };
  const dataSource = restProps?.dataSource;
  const shared = restProps?.shared;
  const dataSourceReadOnly = restProps?.dataSourceReadOnly;
  const computedTagInfo = tagInfo
    ? Array.isArray(tagInfo)
      ? Object.fromEntries(tagInfo.map((t) => [t, ""]))
      : tagInfo
    : { "can-play": "" };
  const primaryTag = (Object.keys(computedTagInfo)[0] ??
    TagType.CanPlay) as TagType;

  // Add loading attributes based on loading options
  const loadingAttributes: Record<string, string> = {};
  if (loading?.behavior) {
    loadingAttributes["loading-behavior"] = loading.behavior;
  }
  if (loading?.customClass) {
    loadingAttributes["loading-class"] = loading.customClass;
  }
  if (loading?.style) {
    loadingAttributes["loading-style"] = loading.style;
  }
  const ref = useRef<HTMLElement>(null);
  const registeredElementRef = useRef<HTMLElement | null>(null);
  const registeredBindingRef = useRef<ElementBinding | undefined>(undefined);
  const warningKeysRef = useRef<Set<string>>(new Set());
  const {
    defaultData,
    defaultPresence: configuredPresence,
    live: configuredLive,
    myDefaultAwareness,
  } = elementProps;
  requireDefaultValue(defaultData, "defaultData");
  requireDefaultValue(configuredPresence, "defaultPresence");
  requireDefaultValue(configuredLive, "live");
  requireDefaultValue(myDefaultAwareness, "myDefaultAwareness");

  const initialLive =
    configuredPresence ?? configuredLive ?? myDefaultAwareness;
  const [data, setData] = useState<T | undefined>(() => defaultData);
  const [awareness, setAwareness] = useState<V[]>(
    initialLive === undefined ? [] : [initialLive],
  );
  const [awarenessByStableId, setAwarenessByStableId] = useState<
    Map<string, V>
  >(new Map());
  const [live, setLive] = useState<V | undefined>(() => initialLive);
  const [users, setUsers] = useState<ElementPerson<V>[]>([]);
  const [me, setMe] = useState<Person<V>>(() => ({
    pid: "",
    color: "",
    isMe: true,
    presence: initialLive as V,
  }));

  // Capture the capability's original render callbacks so we can compose them
  // with the React state updater below. These come from the built-in
  // TagTypeToElement definitions (e.g. CanMove applies element.style.transform).
  // They arrive as extra runtime props via {...TagTypeToElement[TagType.CanMove]} but
  // are omitted from the CanPlayProps type since React components don't normally use them.
  const capabilityUpdate = ((elementProps as any).update ??
    (elementProps as any).updateElement) as
    | ElementInitializer["update"]
    | undefined;
  const capabilityUpdateElementAwareness = (elementProps as any)
    .updateElementAwareness as
    | ElementInitializer["updateElementAwareness"]
    | undefined;

  const syncReactState = (handlerData: ElementAwarenessEventHandlerData) => {
    // Bail when the synced value matches current state. The handler can hand us
    // a fresh reference for unchanged data, and setting it would re-render and
    // re-run the setup effect, looping forever for reference-unstable data.
    setData((prev) =>
      isDeepEqual(prev, handlerData.data) ? prev : (handlerData.data as T),
    );
    setAwareness((prev) =>
      isDeepEqual(prev, handlerData.awareness) ? prev : handlerData.awareness,
    );
    setAwarenessByStableId((prev) =>
      isDeepEqual(prev, handlerData.awarenessByStableId)
        ? prev
        : handlerData.awarenessByStableId,
    );
    setLive((prev) =>
      isDeepEqual(prev, handlerData.live)
        ? prev
        : (handlerData.live as V | undefined),
    );
    setUsers((prev) =>
      isDeepEqual(prev, handlerData.everyone ?? handlerData.users ?? [])
        ? prev
        : ((handlerData.everyone ??
            handlerData.users ??
            []) as ElementPerson<V>[]),
    );
    if (handlerData.me) {
      setMe((prev) =>
        isDeepEqual(prev, handlerData.me)
          ? prev
          : (handlerData.me as Person<V>),
      );
    }
  };

  const updateElement: ElementInitializer["updateElement"] = (handlerData) => {
    syncReactState(handlerData as ElementAwarenessEventHandlerData);
    capabilityUpdate?.(handlerData);
  };

  const updateElementAwareness: ElementInitializer["updateElementAwareness"] = (
    handlerData,
  ) => {
    syncReactState(handlerData);
    capabilityUpdateElementAwareness?.(handlerData);
  };

  const bindingTags = Object.keys(computedTagInfo);
  const getRegisteredHandler = () => {
    const element = ref.current;
    if (!element) return undefined;

    const currentBinding = getElementBinding(element, bindingTags);
    if (!currentBinding) return undefined;

    const registeredBinding = registeredBindingRef.current;
    if (
      registeredBinding &&
      !isSameElementBinding(registeredBinding, currentBinding)
    )
      return undefined;

    const currentHandler = getCurrentElementHandler(
      primaryTag,
      currentBinding.effectiveId,
    );
    if (!currentHandler || currentHandler.element !== element) {
      return undefined;
    }

    registeredBindingRef.current = currentBinding;
    return currentHandler;
  };

  const removeRegisteredElement = () => {
    const element = registeredElementRef.current;
    if (!element) return;
    const binding = registeredBindingRef.current;
    if (binding) {
      withElementBinding(element, binding, () => {
        playhtml.removePlayElement(element);
      });
    } else {
      playhtml.removePlayElement(element);
    }
    registeredElementRef.current = null;
    registeredBindingRef.current = undefined;
  };

  useElementRegistrationEffect(() => {
    if (ref.current) {
      const element = ref.current;
      // The component can render a different root node than last time, e.g.
      // `data.done ? <s /> : <button />`.
      if (registeredElementRef.current !== element) removeRegisteredElement();
      for (const [key, value] of Object.entries(elementProps)) {
        // Skip render callbacks. Composed versions below include both React
        // state updates and built-in DOM updates.
        if (
          key === "update" ||
          key === "updateElement" ||
          key === "updateElementAwareness"
        )
          continue;
        // @ts-ignore
        element[key] = value;
      }
      // @ts-ignore
      delete element.update;
      // @ts-ignore
      element.updateElement = updateElement;
      // @ts-ignore
      element.updateElementAwareness = updateElementAwareness;

      const elementId = getIdForElement(element);
      const handlers = elementHandlers;
      if (elementId && handlers instanceof Map) {
        for (const tag of Object.keys(computedTagInfo) as TagType[]) {
          const handler = handlers.get(tag)?.get(elementId);
          if (!handler || handler.element !== element) continue;
          handler.setEventHandlers({
            onClick: elementProps.onClick,
            onDrag: elementProps.onDrag,
            onDragStart: elementProps.onDragStart,
          });
        }
      }

      // Setup the element, which will handle data-source discovery if needed
      try {
        const currentBinding = getElementBinding(element, bindingTags);
        const registeredBinding = registeredBindingRef.current;
        if (
          registeredBinding &&
          (!currentBinding ||
            !isSameElementBinding(registeredBinding, currentBinding))
        ) {
          removeRegisteredElement();
        }

        playhtml.setupPlayElement(element, {
          ignoreIfAlreadySetup: true,
        });
        const bindingAfterSetup = getElementBinding(element, bindingTags);
        registeredElementRef.current = element;
        registeredBindingRef.current = bindingAfterSetup;
        restoreCapabilityClasses(element, bindingTags);
      } catch (error) {
        console.warn("[@playhtml/react] Failed to setup play element:", error);
      }
    }

    // React runs every cleanup in a commit before any new effect. Letting go of
    // an id here means a component that takes it over in the same commit (a
    // list keyed by index, for example) finds it free.
    return () => {
      const element = registeredElementRef.current;
      const registeredBinding = registeredBindingRef.current;
      if (!element || !registeredBinding) return;
      const currentBinding = getElementBinding(element, bindingTags);
      // A root node React just replaced still carries its old id.
      if (
        !element.isConnected ||
        !currentBinding ||
        !isSameElementBinding(registeredBinding, currentBinding)
      ) {
        removeRegisteredElement();
      }
    };
  });

  // Same timing as registration, so the id is free when another component
  // mounts with it in the same commit (a new `key`, or a different parent).
  useElementRegistrationEffect(() => removeRegisteredElement, []);
  const renderedChildren = children({
    // @ts-ignore
    data,
    everyone: users,
    me,
    live,
    users,
    awareness,
    awarenessByStableId,
    setData: (newData: T | ((draft: T) => void)) => {
      const effectiveId = ref.current
        ? getIdForElement(ref.current as unknown as HTMLElement)
        : undefined;
      if (!effectiveId) {
        console.warn(
          `[@playhtml/react] No effective id for element`,
          ref.current,
        );
        return;
      }
      const handler = getRegisteredHandler();
      if (!handler) {
        console.warn(
          `[@playhtml/react] No handler registered for this element ${effectiveId}`,
        );
        return;
      }
      handler.setData(newData);
      // A controlled input needs its new value before the event ends, or React
      // puts the old one back and the caret jumps to the end. Synced data
      // arrives a moment later, so read this write back now.
      if (isEditingText(ref.current)) {
        handler.setData((draft: T) => {
          const written = JSON.parse(JSON.stringify(draft)) as T;
          setData((prev) => (isDeepEqual(prev, written) ? prev : written));
        });
      }
    },
    setMyPresence: (next) => {
      getRegisteredHandler()?.setMyPresence(next);
    },
    setLive: (next) => {
      getRegisteredHandler()?.replaceMyPresence(next);
    },
    setMyAwareness: (next) => {
      getRegisteredHandler()?.replaceMyPresence(next);
    },
    myAwareness: live,
    ref,
  });

  if (isReactFragment(renderedChildren) && !id) {
    throw new Error(
      `If you pass a single React Fragment as the children, you must also specify 'id' in the props`,
    );
  }

  // Warn when no explicit id is provided. Without one, the core library falls
  // back to hashing element.outerHTML, which can produce different IDs across
  // browsers and break real-time collaboration.
  const childProps = renderedChildren?.props as
    | { id?: string; className?: string; "selector-id"?: string }
    | undefined;
  const childId = childProps?.id;
  const hasConfiguredId = id !== undefined;
  const hasConfiguredDomId = hasConfiguredId && id !== "";
  const warnOnce = (key: string, message: string) => {
    if (warningKeysRef.current.has(key)) return;
    warningKeysRef.current.add(key);
    console.warn(message);
  };
  if (hasConfiguredId && id === "") {
    warnOnce(
      "empty-id",
      `[@playhtml/react] <${primaryTag}> received an empty id prop. ` +
        `Pass a non-empty id to bind shared state to a configured element id.`,
    );
  }
  if (hasConfiguredDomId && childId && id !== childId) {
    const dataSourceElementId = getDataSourceElementId(dataSource);
    const bindingMessage = dataSourceElementId
      ? `Using data-source="${dataSource}" with shared state id="${dataSourceElementId}".`
      : `Using id="${id}" for shared state.`;
    warnOnce(
      `id-conflict:${id}:${childId}:${dataSource ?? ""}`,
      `[@playhtml/react] <${primaryTag}> received id="${id}" but its child element has id="${childId}". ` +
        bindingMessage,
    );
  }
  if (!id && !childId && !dataSource && !childProps?.["selector-id"]) {
    const childType =
      typeof renderedChildren?.type === "string"
        ? `<${renderedChildren.type}>`
        : renderedChildren?.type?.name
          ? `<${(renderedChildren.type as { name: string }).name}>`
          : "<unknown>";
    const classHint = childProps?.className
      ? ` (className="${childProps.className}")`
      : "";
    warnOnce(
      "missing-id",
      `[@playhtml/react] <${primaryTag}> wrapping ${childType}${classHint} has no "id" prop. ` +
        `Cross-browser sync requires a stable id. ` +
        `Add an id to your child element, e.g. <div id="my-element">`,
    );
  }

  return cloneThroughFragments(
    React.Children.only(renderedChildren),
    {
      // @ts-ignore
      ref,
      ...computedTagInfo,
      ...loadingAttributes,
      ...(dataSource ? { "data-source": dataSource } : {}),
      ...(dataSourceReadOnly
        ? { "data-source-read-only": dataSourceReadOnly }
        : {}),
      ...(shared
        ? typeof shared === "string"
          ? { shared: shared }
          : { shared: "" }
        : {}),
      ...(hasConfiguredDomId ? { id } : {}),
    },
    { fragmentId: id },
  );
}

/**
 * Wrapper to create a higher order component that passes down shared, global state to a component.
 * You can either pass in a named function or pass an inline one. See examples below:
 *
 * interface ColorChange {}
 * interface Props {}
 * 1) NAMED FUNCTION
 * function color(
 *   props: Props,
 *   { data, setData }: CanPlayProps<{ colors: ColorChange[] }>
 * ) {
 *   return <div>...</div>;
 * }
 * export const Color = withSharedState(
 *   { defaultData: { colors: [] }, },
 *   color
 * );
 *
 * 2) INLINE FUNCTION
 * export const ColorInline = withSharedState(
 *   { defaultData: { colors: [] as ColorChange[] }, },
 *   ({ data, setData }, props: Props) => {
 *      return <div>...</div>;
 *   }
 * );
 *
 * @warning DATA STORAGE: The `tagInfo` property determines where element data is stored.
 * - `tagInfo: [TagType.CanMove]` → stores under "can-move"
 * - `tagInfo: [TagType.CanToggle]` → stores under "can-toggle"
 * - No `tagInfo` (default) → stores under "can-play"
 *
 * NEVER change the tagInfo of an existing element without implementing data migration,
 * or existing user data will be lost/orphaned.
 *
 * When customizing built-in capabilities (e.g., adding initial position to CanMove),
 * KEEP the tagInfo to preserve data storage location:
 *
 * // CORRECT - keeps data under "can-move"
 * withSharedState<MoveData>((props) => ({
 *   tagInfo: [TagType.CanMove],  // KEEP THIS
 *   defaultData: { x: props.x ?? 0, y: props.y ?? 0 },
 * }), renderFn);
 *
 * // WRONG - orphans existing "can-move" data, now stores under "can-play"
 * withSharedState<MoveData>((props) => ({
 *   defaultData: { x: props.x ?? 0, y: props.y ?? 0 },  // Missing tagInfo!
 * }), renderFn);
 */
export function withSharedState<T extends object, V = any, P = any>(
  playConfig: WithPlayProps<T, V> | ((props: P) => WithPlayProps<T, V>),
  component: (
    playProps: ReactElementEventHandlerData<T, V>,
    props: P,
  ) => React.ReactElement,
  options?: WithPlayOptionalProps,
): (props: P) => JSX.Element {
  const renderChildren = (props: P): JSX.Element => {
    const configForProps =
      typeof playConfig === "function" ? playConfig(props) : playConfig;

    return (
      <CanPlayElement
        standalone={options?.standalone}
        loading={options?.loading || configForProps.loading}
        {...configForProps}
        {...options}
      >
        {(playData) => component(playData, props)}
      </CanPlayElement>
    );
  };

  return renderChildren;
}
