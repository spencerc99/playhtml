// ABOUTME: What the full table and the small studies share: one sandbox and whichever model is answering.
// ABOUTME: REVIEW marks the published review page, which has its own network block and no way to reach a local model.

import type { Model } from "./model";
import { Sandbox } from "./sandbox";

declare const __SKETCH_REVIEW__: boolean | undefined;
export const REVIEW =
  typeof __SKETCH_REVIEW__ !== "undefined" && __SKETCH_REVIEW__;
export const ASSETS = "./scraps/";
export const sandbox = new Sandbox({ bareWorkers: REVIEW });

let model: Model | null = null;
export const currentModel = (): Model | null => model;
export const setModel = (next: Model | null): void => {
  model = next;
};
