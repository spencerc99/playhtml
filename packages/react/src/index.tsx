// ABOUTME: Exposes the core React bindings for playhtml components.
// ABOUTME: Re-exports can-play elements, shared-state helpers, hooks, and the provider.
import playhtml from "./playhtml-singleton";

export { CanPlayElement, withSharedState } from "./CanPlayElement";
export type {
  CanPlayProps,
  LoadingOptions,
  WithPlayOptionalProps,
  WithPlayProps,
} from "./CanPlayElement";
export { playhtml };
export { PlayProvider, PlayContext } from "./PlayProvider";
export type { PlayContextInfo, PlayContextPeople } from "./PlayProvider";
export { usePlayContext } from "./usePlayContext";
export {
  useCursorPresences,
  useCursorZone,
  usePeople,
  usePresence,
  usePageData,
  usePresenceRoom,
  usePlayerIdentity,
  useUsers,
} from "./hooks";
export {
  CanMoveElement,
  CanSpinElement,
  CanToggleElement,
  CanGrowElement,
  CanDuplicateElement,
  CanHoverElement,
} from "./elements";
