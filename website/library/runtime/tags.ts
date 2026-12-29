// ABOUTME: Turns library components into custom element tags backed by playhtml's shared data.
// ABOUTME: Curated ones render in the page; everyone else's run in a Box.

import { type PlayElementHandle, playhtml } from "playhtml";
import { Box, type BoxManifest, type BoxPerson } from "./box";
import {
  type ComponentDefinition,
  readAttributes,
  scopeStyles,
} from "./component";

export type LibraryTag =
  | { tag: string; boxed: false; definition: ComponentDefinition }
  | { tag: string; boxed: true; source: string };

interface Mounted {
  update(): void;
  remove(): void;
}

function injectStyles(definition: ComponentDefinition): void {
  const id = `${definition.tag}-styles`;
  if (!definition.styles || document.getElementById(id)) return;
  const style = document.createElement("style");
  style.id = id;
  // In a layer, so any rule on the site that uses the component wins.
  style.textContent = `@layer playhtml-components {\n${scopeStyles(`:where(${definition.tag})`, definition.styles)}\n}`;
  document.head.append(style);
}

/** Runs once per visit, after the shared data arrives, so a count never writes over it. */
function onFirstVisit(element: HTMLElement, run: () => void): void {
  const key = `playhtml-visit:${location.pathname}#${element.id}`;
  if (sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, "1");
  void playhtml.ready.then(run);
}

function mountInPage(
  element: HTMLElement,
  definition: ComponentDefinition,
): Mounted {
  injectStyles(definition);
  const handle = playhtml.register(element, {
    defaultData: definition.defaultData ?? {},
    ...(definition.defaultPresence !== undefined
      ? { defaultPresence: definition.defaultPresence }
      : {}),
    ...(definition.defaultLocalData !== undefined
      ? { defaultLocalData: definition.defaultLocalData }
      : {}),
    view: (context) =>
      definition.view({
        ...context,
        attrs: readAttributes(definition.attributes, (name) =>
          element.getAttribute(name),
        ),
      }) as any,
    onMount: ({ requestUpdate, setData }) => {
      const { onVisit } = definition;
      if (onVisit) {
        onFirstVisit(element, () => onVisit({ setData: setData as any }));
      }
      if (!definition.every) return;
      const timer = window.setInterval(requestUpdate, definition.every);
      return () => window.clearInterval(timer);
    },
  });
  return {
    update: () => handle.requestUpdate(),
    remove: () => handle.unregister(),
  };
}

const toBoxPerson = (person: any): BoxPerson => ({
  pid: person.pid,
  name: person.name,
  color: person.color,
  isMe: person.isMe,
  presence: person.presence,
});

function mountInBox(element: HTMLElement, source: string): Mounted {
  let handle: PlayElementHandle | null = null;
  let manifest: BoxManifest | null = null;
  let latest: any = null;

  const send = () => {
    if (!latest || !manifest) return;
    box.send({
      data: latest.data,
      everyone: latest.everyone.map(toBoxPerson),
      me: toBoxPerson(latest.me),
      attrs: readAttributes(manifest.attributes, (name) =>
        element.getAttribute(name),
      ),
    });
  };

  const box = new Box(element, source, {
    onHello: (hello) => {
      manifest = hello;
      handle = playhtml.register(element, {
        defaultData: hello.defaultData,
        ...(hello.defaultPresence !== null
          ? { defaultPresence: hello.defaultPresence }
          : {}),
        update: (context) => {
          latest = context;
          send();
        },
      });
      if (hello.countsVisits) onFirstVisit(element, () => box.visit());
    },
    onEdit: (mutate) => handle?.setData(mutate),
    onReplace: (data) => handle?.setData(data),
    onPresence: (presence) => handle?.setMyPresence(presence),
    onPaused: () => element.setAttribute("data-paused", ""),
    onError: (message) => console.warn(`[${element.localName}]`, message),
  });

  return {
    update: send,
    remove: () => {
      handle?.unregister();
      box.remove();
    },
  };
}

export function defineTag(entry: LibraryTag): void {
  if (customElements.get(entry.tag)) return;

  customElements.define(
    entry.tag,
    class extends HTMLElement {
      private mounted: Mounted | null = null;
      private attributeWatcher: MutationObserver | null = null;

      connectedCallback() {
        if (!this.id) this.id = entry.tag;
        this.style.display ||= entry.boxed ? "block" : "";
        this.mounted = entry.boxed
          ? mountInBox(this, entry.source)
          : mountInPage(this, entry.definition);
        this.attributeWatcher = new MutationObserver(() =>
          this.mounted?.update(),
        );
        this.attributeWatcher.observe(this, { attributes: true });
      }

      disconnectedCallback() {
        this.attributeWatcher?.disconnect();
        this.mounted?.remove();
        this.mounted = null;
      }
    },
  );
}
