// ABOUTME: One component alone on a page, as one visitor sees it.
// ABOUTME: Component pages show two of these side by side, each with its own identity.

import { playhtml } from "playhtml";
import { getLocalPreviewInitOptions } from "../../components/home/localPreview";
import { defineEntry, findEntry } from "../catalog";

const entry = findEntry(new URLSearchParams(location.search).get("c"));

if (entry) {
  defineEntry(entry);
  const element = document.createElement(entry.tag);
  element.id = entry.tag;

  const setAttributes = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      if (name in entry.attributes) element.setAttribute(name, String(value));
    }
  };
  new URLSearchParams(location.search).forEach((value, name) =>
    setAttributes({ [name]: value }),
  );
  window.addEventListener("message", (event) => {
    if (event.origin === location.origin && event.data?.libraryAttributes) {
      setAttributes(event.data.libraryAttributes);
    }
  });

  document.getElementById("stage")!.append(element);
  const { cursorRoom, ...localPreview } = getLocalPreviewInitOptions();
  void playhtml.init({
    room: "component-library-prototype",
    ...localPreview,
    cursors: { enabled: true, room: () => `stage-${entry.tag}` },
  });
}
