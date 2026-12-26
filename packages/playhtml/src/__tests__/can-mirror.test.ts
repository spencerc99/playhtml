// ABOUTME: Behavioral test suite for the can-mirror capability, modeling two
// ABOUTME: clients sharing DOM state (observe -> shared state -> apply on peer).

import { describe, it, expect, beforeEach } from "vitest";
import * as Y from "yjs";
import { syncedStore, getYjsDoc } from "@syncedstore/core";
import {
  canMirrorInitializer,
  type ElementState,
} from "../../../common/src/canMirror";

// Most tests model two clients sharing one plain state object: a source
// observes its DOM into shared state, the state crosses the wire, and a sink
// applies it. This exercises the full observe -> serialize -> apply path with a
// real MutationObserver and real DOM. The plain object is faster and keeps the
// broad behavioral coverage readable.
//
// The "CRDT-backed" section at the bottom instead runs each client over a real
// @syncedstore/core store + Y.Doc, with writes going through
// doc.transact(() => mutator(proxy)) exactly as the runtime does, and updates
// merged between docs with Y.applyUpdate. That section exercises the actual
// CRDT proxy semantics canMirror writes against (only push/splice sync) and
// true concurrent-edit convergence, which a plain object can't model.

// MutationObserver callbacks are async (microtask). Flush them.
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

// Deep clone, the way state crosses the wire between clients (it is serialized,
// never shared by reference).
const wire = (state: ElementState): ElementState =>
  JSON.parse(JSON.stringify(state));

// A single client: an element with can-mirror mounted. It observes its own DOM
// (writing to `state`) and can apply incoming remote state to its DOM.
interface Client {
  element: HTMLElement;
  state: ElementState;
  applyRemote: (incoming: ElementState) => void;
  setAwareness: (awareness: { hover: boolean; focus: boolean }[]) => void;
  published: unknown[];
}

function mountClient(element: HTMLElement): Client {
  document.body.appendChild(element);
  const client: Client = {
    element,
    published: [],
    state: canMirrorInitializer.defaultData!(element) as ElementState,
    applyRemote(incoming) {
      canMirrorInitializer.updateElement!({
        element,
        data: incoming,
      } as any);
    },
    setAwareness(awareness) {
      canMirrorInitializer.updateElementAwareness!({
        element,
        awareness,
      } as any);
    },
  };
  canMirrorInitializer.onMount!({
    getElement: () => element,
    setData: (updater: any) => {
      if (typeof updater === "function") updater(client.state);
      else client.state = updater;
    },
    setMyAwareness: (value: unknown) => {
      client.published.push(value);
    },
  } as any);
  return client;
}

// Build a fresh element from an HTML string for a peer to receive state onto.
function elementFromHTML(html: string): HTMLElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild as HTMLElement;
}

// Source observes its mutations into shared state; sink applies that state.
// Returns the cloned state that crossed the wire.
async function sync(source: Client, sink: Client): Promise<ElementState> {
  await flush();
  const onWire = wire(source.state);
  sink.applyRemote(onWire);
  return onWire;
}

// Compare two DOM trees by serialized HTML, the user-visible source of truth.
function expectMirrored(a: HTMLElement, b: HTMLElement) {
  expect(b.outerHTML).toBe(a.outerHTML);
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("can-mirror: attributes", () => {
  it("mirrors an added attribute", async () => {
    const source = mountClient(elementFromHTML(`<div id="a"></div>`));
    const sink = mountClient(elementFromHTML(`<div id="a"></div>`));

    source.element.setAttribute("data-state", "active");
    await sync(source, sink);

    expect(sink.element.getAttribute("data-state")).toBe("active");
    expectMirrored(source.element, sink.element);
  });

  it("mirrors a changed attribute value", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="a" class="off"></div>`),
    );
    const sink = mountClient(elementFromHTML(`<div id="a" class="off"></div>`));

    source.element.setAttribute("class", "on");
    await sync(source, sink);

    expect(sink.element.getAttribute("class")).toBe("on");
  });

  it("mirrors a removed attribute", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="a" data-temp="x"></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="a" data-temp="x"></div>`),
    );

    source.element.removeAttribute("data-temp");
    await sync(source, sink);

    expect(sink.element.hasAttribute("data-temp")).toBe(false);
  });

  it("does not mirror a nested attribute removal by itself", async () => {
    const html = `<div id="root"><span data-temp="x">child</span></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    source.element.querySelector("span")!.removeAttribute("data-temp");
    await sync(source, sink);

    expect(sink.element.querySelector("span")!.getAttribute("data-temp")).toBe(
      "x",
    );
  });

  it("mirrors the native open attribute on <details>", async () => {
    const source = mountClient(
      elementFromHTML(`<details id="d"><summary>x</summary></details>`),
    );
    const sink = mountClient(
      elementFromHTML(`<details id="d"><summary>x</summary></details>`),
    );

    (source.element as HTMLDetailsElement).open = true;
    await sync(source, sink);

    expect((sink.element as HTMLDetailsElement).open).toBe(true);
  });

  it("does not persist ephemeral hover/focus attributes into shared state", async () => {
    const source = mountClient(elementFromHTML(`<div id="a"></div>`));

    source.element.setAttribute("data-playhtml-hover", "");
    source.element.setAttribute("data-playhtml-focus", "");
    await flush();

    const attrs = (source.state as any).attributes;
    expect(attrs["data-playhtml-hover"]).toBeUndefined();
    expect(attrs["data-playhtml-focus"]).toBeUndefined();
  });

  it("does not persist ephemeral attributes during child resyncs", async () => {
    const html = `<div id="root"><p>a</p><p>b</p></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    source.element.setAttribute("data-playhtml-hover", "");
    source.element.removeChild(source.element.lastElementChild!);
    await sync(source, sink);

    const attrs = (source.state as any).attributes;
    expect(attrs["data-playhtml-hover"]).toBeUndefined();
    expect(sink.element.hasAttribute("data-playhtml-hover")).toBe(false);
    expect(
      Array.from(sink.element.querySelectorAll("p")).map((p) => p.textContent),
    ).toEqual(["a"]);
  });

  it("still persists a real attribute changed alongside an ephemeral one", async () => {
    const source = mountClient(elementFromHTML(`<div id="a"></div>`));
    const sink = mountClient(elementFromHTML(`<div id="a"></div>`));

    source.element.setAttribute("data-playhtml-hover", "");
    source.element.setAttribute("data-real", "1");
    await sync(source, sink);

    expect(sink.element.getAttribute("data-real")).toBe("1");
    expect(sink.element.hasAttribute("data-playhtml-hover")).toBe(false);
  });

  it("keeps local inspect classes while applying mirrored class state", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="a" class="__playhtml-element"></div>`),
    );
    const sink = mountClient(
      elementFromHTML(
        `<div id="a" class="__playhtml-element ph-inspect-highlight"></div>`,
      ),
    );

    source.element.setAttribute("data-rev", "1");
    await sync(source, sink);

    expect(sink.element.classList.contains("ph-inspect-highlight")).toBe(true);
    expect(sink.element.getAttribute("data-rev")).toBe("1");
    expect(sink.element.classList.contains("__playhtml-element")).toBe(true);
    expect((sink.state as any).attributes.class).toBeUndefined();
  });

  it("excludes playhtml loading markers from mirrored state", () => {
    const element = elementFromHTML(
      `<div id="a" class="removal-target __playhtml-element playhtml-loading" aria-busy="true" aria-live="polite"></div>`,
    );

    const state = canMirrorInitializer.defaultData!(element) as any;

    expect(state.attributes.class).toBe("removal-target");
    expect(state.attributes["aria-busy"]).toBeUndefined();
    expect(state.attributes["aria-live"]).toBeUndefined();
  });

  it("excludes custom loading classes from mirrored state", () => {
    const element = elementFromHTML(
      `<div id="a" class="removal-target playhtml-loading waiting" loading-class="waiting"></div>`,
    );

    const state = canMirrorInitializer.defaultData!(element) as any;

    expect(state.attributes.class).toBe("removal-target");
    expect(state.attributes["loading-class"]).toBe("waiting");
  });

  it("mirrors a custom loading class after loading finishes", async () => {
    const source = mountClient(
      elementFromHTML(
        `<div id="a" class="removal-target" loading-class="ready"></div>`,
      ),
    );
    const sink = mountClient(
      elementFromHTML(
        `<div id="a" class="removal-target" loading-class="ready"></div>`,
      ),
    );

    source.element.classList.add("ready");
    await sync(source, sink);

    expect((source.state as any).attributes.class).toBe("removal-target ready");
    expect(sink.element.className).toBe("removal-target ready");
  });

  it("applies loading-time default state without restoring loading markers", () => {
    const element = elementFromHTML(
      `<div id="a" class="removal-target __playhtml-element playhtml-loading" aria-busy="true" aria-live="polite"></div>`,
    );
    const defaultState = canMirrorInitializer.defaultData!(
      element,
    ) as ElementState;
    element.className = "removal-target __playhtml-element is-active";
    element.removeAttribute("aria-busy");
    element.removeAttribute("aria-live");

    canMirrorInitializer.updateElement!({
      element,
      data: defaultState,
    } as any);

    expect(element.className).toBe("removal-target __playhtml-element");
    expect(element.hasAttribute("aria-busy")).toBe(false);
    expect(element.hasAttribute("aria-live")).toBe(false);
  });
});

describe("can-mirror: child add/remove", () => {
  it("mirrors an added child", async () => {
    const source = mountClient(elementFromHTML(`<ul id="l"></ul>`));
    const sink = mountClient(elementFromHTML(`<ul id="l"></ul>`));

    const li = document.createElement("li");
    li.textContent = "one";
    source.element.appendChild(li);
    await sync(source, sink);

    expectMirrored(source.element, sink.element);
    expect(sink.element.children.length).toBe(1);
  });

  it("mirrors a removed child", async () => {
    const source = mountClient(
      elementFromHTML(`<ul id="l"><li>a</li><li>b</li></ul>`),
    );
    const sink = mountClient(
      elementFromHTML(`<ul id="l"><li>a</li><li>b</li></ul>`),
    );

    source.element.removeChild(source.element.lastElementChild!);
    await sync(source, sink);

    expectMirrored(source.element, sink.element);
    expect(sink.element.children.length).toBe(1);
    expect(sink.element.textContent).toBe("a");
  });

  it("keeps count correct removing the last of identical children", async () => {
    const html = `<div id="g"><img src="cat.jpg"><img src="cat.jpg"><img src="cat.jpg"></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    source.element.removeChild(source.element.lastChild!);
    await sync(source, sink);

    expect(sink.element.children.length).toBe(2);
    expectMirrored(source.element, sink.element);
  });

  it("adds identical children without deduping them", async () => {
    const source = mountClient(elementFromHTML(`<div id="g"></div>`));
    const sink = mountClient(elementFromHTML(`<div id="g"></div>`));

    for (let i = 0; i < 4; i++) {
      const img = document.createElement("img");
      img.src = "cat.jpg";
      source.element.appendChild(img);
      await flush();
    }

    expect((source.state as any).children.length).toBe(4);
    await sync(source, sink);
    expect(sink.element.children.length).toBe(4);
  });

  it("clearing all children mirrors to an empty element", async () => {
    const html = `<ul id="l"><li>a</li><li>b</li></ul>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    source.element.innerHTML = "";
    await sync(source, sink);

    expect(sink.element.children.length).toBe(0);
    expectMirrored(source.element, sink.element);
  });

  it("keeps local inspect labels while applying mirrored children", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="a"><span>real</span></div>`),
    );
    const sink = mountClient(
      elementFromHTML(
        `<div id="a"><span>real</span><div class="ph-inspect-label">#a</div></div>`,
      ),
    );

    const remoteChild = document.createElement("span");
    remoteChild.textContent = "remote";
    source.element.appendChild(remoteChild);
    await sync(source, sink);

    expect(
      Array.from(sink.element.querySelectorAll(":scope > span")).map(
        (span) => span.textContent,
      ),
    ).toEqual(["real", "remote"]);
    expect(
      sink.element.querySelectorAll(":scope > .ph-inspect-label"),
    ).toHaveLength(1);
    expect((sink.state as any).children).toHaveLength(1);
  });

  it("does not recreate inspect labels from incoming mirrored state", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="a"><span>real</span></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="a"><span>real</span></div>`),
    );
    const incoming = wire(source.state) as any;
    incoming.children.push({
      nodeType: "HTMLElement",
      tagName: "div",
      attributes: { class: "ph-inspect-label" },
      children: [{ nodeType: "Text", textContent: "#a" }],
    });

    sink.applyRemote(incoming);

    expect(sink.element.querySelectorAll(":scope > span")).toHaveLength(1);
    expect(
      sink.element.querySelectorAll(":scope > .ph-inspect-label"),
    ).toHaveLength(0);
  });

  it("does not mirror a nested child removal by itself", async () => {
    const html = `<div id="root"><ul><li>a</li><li>b</li></ul></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    const list = source.element.querySelector("ul")!;
    list.removeChild(list.lastElementChild!);
    await sync(source, sink);

    expect(
      Array.from(sink.element.querySelectorAll("li")).map(
        (li) => li.textContent,
      ),
    ).toEqual(["a", "b"]);
  });

  it("mirrors a reordered child list", async () => {
    const html = `<ul id="l"><li>a</li><li>b</li><li>c</li></ul>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    // Move the first item to the end: a,b,c -> b,c,a
    source.element.appendChild(source.element.firstElementChild!);
    await sync(source, sink);

    expect(Array.from(sink.element.children).map((c) => c.textContent)).toEqual(
      ["b", "c", "a"],
    );
    expectMirrored(source.element, sink.element);
  });
});

describe("can-mirror: mixed text and element children", () => {
  it("preserves order removing a middle element among text nodes", async () => {
    const html = `<div id="m">intro <span>first</span> middle <span>second</span></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    const firstSpan = source.element.querySelector("span")!;
    source.element.removeChild(firstSpan);
    await sync(source, sink);

    expect(
      Array.from(sink.element.childNodes).map((n) => n.textContent),
    ).toEqual(["intro ", " middle ", "second"]);
    expectMirrored(source.element, sink.element);
  });

  it("replaces a node whose kind changes at a position", async () => {
    // Sink starts where DOM/state diverge by node kind at the same index,
    // forcing the apply path to replace rather than update in place.
    const source = mountClient(
      elementFromHTML(`<div id="m"><span>only</span></div>`),
    );
    const sink = mountClient(elementFromHTML(`<div id="m">plain text</div>`));

    // Source unchanged; apply its element-child state onto a text-child sink.
    await sync(source, sink);

    expect(sink.element.children.length).toBe(1);
    expect(sink.element.firstElementChild!.tagName).toBe("SPAN");
    expectMirrored(source.element, sink.element);
  });

  it("replaces an element whose tag changes at a position", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="m"><b>bold</b></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="m"><i>italic</i></div>`),
    );

    await sync(source, sink);

    expect(sink.element.firstElementChild!.tagName).toBe("B");
    expectMirrored(source.element, sink.element);
  });
});

describe("can-mirror: character data", () => {
  it("mirrors a text change that surfaces via an input event", async () => {
    // Contenteditable surfaces browser edits through input events, which
    // resnapshot form state and child structure together.
    const source = mountClient(
      elementFromHTML(`<p id="p" contenteditable="true">hello</p>`),
    );
    const sink = mountClient(
      elementFromHTML(`<p id="p" contenteditable="true">hello</p>`),
    );

    source.element.firstChild!.textContent = "goodbye";
    source.element.dispatchEvent(new Event("input", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.textContent).toBe("goodbye");
  });

  it("does not observe a direct text-child mutation without an input event", async () => {
    // A bare text edit on a child node, with no input event or root-level
    // mutation, is outside the default can-mirror observer boundary.
    const source = mountClient(elementFromHTML(`<p id="p">hello</p>`));

    source.element.firstChild!.textContent = "goodbye";
    await flush();

    expect((source.state as any).children[0].textContent).toBe("hello");
  });
});

describe("can-mirror: form state", () => {
  it("mirrors a checkbox checked toggle", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="c"><input type="checkbox"></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="c"><input type="checkbox"></div>`),
    );

    const box = source.element.querySelector("input")!;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.querySelector("input")!.checked).toBe(true);
  });

  it("mirrors a text input value", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="t"><input type="text"></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="t"><input type="text"></div>`),
    );

    const input = source.element.querySelector("input")!;
    input.value = "typed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.querySelector("input")!.value).toBe("typed");
  });

  it("mirrors a textarea value", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="t"><textarea></textarea></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="t"><textarea></textarea></div>`),
    );

    const ta = source.element.querySelector("textarea")!;
    ta.value = "multi\nline";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.querySelector("textarea")!.value).toBe("multi\nline");
  });

  it("mirrors a select selectedIndex", async () => {
    const html = `<div id="s"><select><option>a</option><option>b</option><option>c</option></select></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    const select = source.element.querySelector("select")!;
    select.selectedIndex = 2;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.querySelector("select")!.selectedIndex).toBe(2);
  });

  it("mirrors a radio selection within a group", async () => {
    const html = `<div id="r"><input type="radio" name="g" value="x"><input type="radio" name="g" value="y"></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    const radios = source.element.querySelectorAll("input");
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change", { bubbles: true }));
    await sync(source, sink);

    const sinkRadios = sink.element.querySelectorAll("input");
    expect(sinkRadios[0].checked).toBe(false);
    expect(sinkRadios[1].checked).toBe(true);
  });
});

describe("can-mirror: forms filled in quickly", () => {
  const html = `<form id="f"><input id="name" /><input id="email" /></form>`;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("keeps unsaved typing when only presence changed", () => {
    const client = mountClient(elementFromHTML(html));
    const saved = wire(client.state);
    client.applyRemote(saved);
    const name = client.element.querySelector("input")!;
    name.value = "Ada";
    client.applyRemote(saved);
    expect(name.value).toBe("Ada");
  });

  it("writes only the changed field when writes are queued", () => {
    const element = elementFromHTML(html) as HTMLFormElement;
    const queued: Array<(draft: any) => void> = [];
    canMirrorInitializer.onMount!({
      getElement: () => element,
      setData: (write: any) => queued.push(write),
      setMyAwareness: () => {},
    } as any);
    const draft = canMirrorInitializer.defaultData!(element) as any;
    type(element.querySelector("input")!, "Ada");
    // Someone else's email arrives before the queued write runs.
    draft.children[1].formState.value = "ada@example.com";
    queued.forEach((write) => write(draft));

    expect(draft.children[0].formState.value).toBe("Ada");
    expect(draft.children[1].formState.value).toBe("ada@example.com");
  });

  it("writes to the field that was typed in when someone reorders the form first", () => {
    const element = elementFromHTML(
      `<form><input id="first" value="1"><input id="second" value="2"></form>`,
    ) as HTMLFormElement;
    const queued: Array<(draft: any) => void> = [];
    canMirrorInitializer.onMount!({
      getElement: () => element,
      setData: (write: any) => queued.push(write),
      setMyAwareness: () => {},
    } as any);
    const draft = canMirrorInitializer.defaultData!(element) as any;
    type(element.querySelector("#first")!, "Ada");
    draft.children.reverse();
    queued.forEach((write) => write(draft));

    expect(
      draft.children.map((child: any) => [child.attributes.id, child.formState.value]),
    ).toEqual([
      ["second", "2"],
      ["first", "Ada"],
    ]);
  });

  it("leaves file inputs alone so the rest of the form still syncs", async () => {
    const withFile = `<form id="f"><input type="file" /><input id="name" /></form>`;
    const source = mountClient(elementFromHTML(withFile));
    const sink = mountClient(elementFromHTML(withFile));
    const file = source.element.querySelector("input")!;
    Object.defineProperty(file, "value", { value: "C:\\fakepath\\cat.png" });
    file.dispatchEvent(new Event("change", { bubbles: true }));
    type(source.element.querySelector("#name")!, "Ada");
    const state = (await sync(source, sink)) as any;

    expect(state.children[0].formState).toBeUndefined();
    expect(sink.element.querySelector<HTMLInputElement>("#name")!.value).toBe(
      "Ada",
    );

    // Rooms saved before this may still hold a file name.
    state.children[0].formState = { value: "C:\\fakepath\\cat.png" };
    state.children[1].formState = { value: "Grace" };
    sink.applyRemote(wire(state));
    expect(sink.element.querySelector<HTMLInputElement>("#name")!.value).toBe(
      "Grace",
    );
  });

  it("shows the chosen option of a select that was added later", async () => {
    const source = mountClient(elementFromHTML(`<form id="f"></form>`));
    source.element.innerHTML = `<select><option>red</option><option>blue</option></select>`;
    source.element.querySelector("select")!.selectedIndex = 1;
    const sink = mountClient(elementFromHTML(`<form id="f"></form>`));
    await sync(source, sink);
    expect(sink.element.querySelector("select")!.value).toBe("blue");
  });
});

describe("can-mirror: children with ids", () => {
  const list = `<ul id="l">${[0, 1, 2, 3].map((i) => `<li id="li-${i}">${i}</li>`).join("")}</ul>`;
  const ids = (element: HTMLElement) =>
    Array.from(element.children, (child) => child.id);

  it("keeps each child's own DOM node when a sibling is removed, moved or added", async () => {
    const source = mountClient(elementFromHTML(list));
    const sink = mountClient(elementFromHTML(list));
    const nodes = new Map(Array.from(sink.element.children, (n) => [n.id, n]));

    source.element.querySelector("#li-1")!.remove();
    source.element.prepend(source.element.querySelector("#li-3")!);
    const added = document.createElement("li");
    added.id = "li-new";
    source.element.insertBefore(added, source.element.children[1]);
    await sync(source, sink);

    expect(ids(sink.element)).toEqual(["li-3", "li-new", "li-0", "li-2"]);
    for (const id of ["li-0", "li-2", "li-3"]) {
      expect(sink.element.querySelector(`#${id}`)).toBe(nodes.get(id));
    }
    expectMirrored(source.element, sink.element);
  });

  it("keeps a child's own DOM node when a sibling without an id lands before it", async () => {
    const source = mountClient(elementFromHTML(`<ul><li id="a">a</li></ul>`));
    const sink = mountClient(elementFromHTML(`<ul><li id="a">a</li></ul>`));
    const node = sink.element.querySelector("#a");

    const added = document.createElement("li");
    added.textContent = "new";
    source.element.prepend(added);
    await sync(source, sink);

    expect(sink.element.querySelector("#a")).toBe(node);
    expectMirrored(source.element, sink.element);
  });

  it("does not duplicate a restyled child when two people edit the list at once", async () => {
    const { a, b } = makeRoom(
      "l",
      elementFromHTML(list),
      elementFromHTML(list),
    );
    // A nested capability restyles its own element, which the list doesn't watch.
    for (const { element } of [a, b]) {
      element.querySelector("#li-2")!.setAttribute("class", "toggled");
    }
    a.element.querySelector("#li-1")!.remove();
    const added = document.createElement("li");
    added.id = "li-new";
    b.element.append(added);
    await flush();
    mergeDocs(a, b);
    a.applyState();
    b.applyState();

    expect(ids(a.element)).toEqual(["li-0", "li-2", "li-3", "li-new"]);
    expect(ids(b.element)).toEqual(ids(a.element));
  });
});

describe("can-mirror: contenteditable", () => {
  it("mirrors text typed into a contenteditable div", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="e" contenteditable="true">start</div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="e" contenteditable="true">start</div>`),
    );

    source.element.firstChild!.textContent = "start edited";
    source.element.dispatchEvent(new Event("input", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.textContent).toBe("start edited");
  });

  it("mirrors a new list item added in a contenteditable list", async () => {
    const html = `<ul id="e" contenteditable="true"><li>one</li></ul>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    const li = document.createElement("li");
    li.textContent = "two";
    source.element.appendChild(li);
    // contenteditable mutations fire input, not just childList.
    source.element.dispatchEvent(new Event("input", { bubbles: true }));
    await sync(source, sink);

    expect(
      Array.from(sink.element.querySelectorAll("li")).map((l) => l.textContent),
    ).toEqual(["one", "two"]);
  });
});

describe("can-mirror: awareness (hover/focus)", () => {
  it("shows the hover attribute when any peer is hovering", () => {
    const client = mountClient(elementFromHTML(`<div id="a"></div>`));

    client.setAwareness([{ hover: true, focus: false }]);
    expect(client.element.hasAttribute("data-playhtml-hover")).toBe(true);

    client.setAwareness([{ hover: false, focus: false }]);
    expect(client.element.hasAttribute("data-playhtml-hover")).toBe(false);
  });

  it("shows the focus attribute when any peer is focused", () => {
    const client = mountClient(elementFromHTML(`<div id="a"></div>`));

    client.setAwareness([
      { hover: false, focus: false },
      { hover: false, focus: true },
    ]);
    expect(client.element.hasAttribute("data-playhtml-focus")).toBe(true);

    client.setAwareness([{ hover: false, focus: false }]);
    expect(client.element.hasAttribute("data-playhtml-focus")).toBe(false);
  });
});

describe("can-mirror: minimal shared writes", () => {
  const siblings = (n: number) =>
    Array.from({ length: n }, (_, i) => `<p>item ${i}</p>`).join("");

  it("typing in an input rewrites only that input, not its siblings", async () => {
    const client = mountClient(
      elementFromHTML(`<div id="f">${siblings(50)}<input /></div>`),
    );
    const root = client.state as any;
    const siblingStates = root.children.slice(0, 50);
    const input = client.element.querySelector("input")!;

    input.value = "hello";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();

    root.children.slice(0, 50).forEach((child: unknown, i: number) => {
      expect(child).toBe(siblingStates[i]);
    });
    expect(root.children[50].formState).toEqual({ value: "hello" });
  });

  it("appending a child keeps the existing child entries", async () => {
    const client = mountClient(
      elementFromHTML(`<ul id="l">${siblings(50)}</ul>`),
    );
    const root = client.state as any;
    const before = root.children.slice();

    const li = document.createElement("p");
    li.textContent = "new";
    client.element.appendChild(li);
    await flush();

    expect(root.children).toHaveLength(51);
    before.forEach((child: unknown, i: number) => {
      expect(root.children[i]).toBe(child);
    });
  });

  it("syncs a nested input's value to the right entry", async () => {
    const source = mountClient(
      elementFromHTML(
        `<form id="f"><p>a</p><label>name <input /></label><select><option>x</option><option>y</option></select></form>`,
      ),
    );
    const sink = mountClient(
      elementFromHTML(
        `<form id="f"><p>a</p><label>name <input /></label><select><option>x</option><option>y</option></select></form>`,
      ),
    );
    const input = source.element.querySelector("input")!;
    input.value = "ada";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const select = source.element.querySelector("select")!;
    select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await sync(source, sink);

    expect(sink.element.querySelector("input")!.value).toBe("ada");
    expect(sink.element.querySelector("select")!.selectedIndex).toBe(1);
  });

  it("unchecks the previous radio in shared state so late joiners see the latest pick", async () => {
    const html = `<form id="r"><input type="radio" name="g" value="a" /><input type="radio" name="g" value="b" /></form>`;
    const source = mountClient(elementFromHTML(html));
    const [a, b] = Array.from(
      source.element.querySelectorAll("input"),
    ) as HTMLInputElement[];

    b.checked = true;
    b.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    a.checked = true;
    a.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();

    const root = source.state as any;
    expect(root.children[0].formState).toEqual({ checked: true });
    expect(root.children[1].formState).toEqual({ checked: false });

    const late = mountClient(elementFromHTML(html));
    await sync(source, late);
    const [lateA, lateB] = Array.from(
      late.element.querySelectorAll("input"),
    ) as HTMLInputElement[];
    expect(lateA.checked).toBe(true);
    expect(lateB.checked).toBe(false);
  });

  it("mirrors a burst of appends made in one go", async () => {
    const source = mountClient(
      elementFromHTML(`<ul id="l">${siblings(20)}</ul>`),
    );
    const sink = mountClient(
      elementFromHTML(`<ul id="l">${siblings(20)}</ul>`),
    );
    for (let i = 0; i < 30; i++) {
      const p = document.createElement("p");
      p.textContent = `new ${i}`;
      source.element.appendChild(p);
    }
    source.element.firstElementChild!.remove();
    await sync(source, sink);
    expectMirrored(source.element, sink.element);
  });

  it("still mirrors contenteditable typing that changes nested text", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="c" contenteditable><b>bold</b> tail</div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="c" contenteditable><b>bold</b> tail</div>`),
    );
    source.element.querySelector("b")!.firstChild!.textContent = "bolder";
    source.element.dispatchEvent(new Event("input", { bubbles: true }));
    await sync(source, sink);
    expectMirrored(source.element, sink.element);
  });
});

describe("can-mirror: nested can-mirror children own their contents", () => {
  const board = (card: string) =>
    `<ul id="board"><li>plain</li><li id="card-1" can-mirror>${card}</li></ul>`;

  it("leaves an existing nested can-mirror's contents alone when applying the parent", async () => {
    const source = mountClient(elementFromHTML(board("<p>stale copy</p>")));
    const sink = mountClient(elementFromHTML(board("<p>fresh</p><p>more</p>")));
    source.element.setAttribute("data-mood", "sunny");
    await sync(source, sink);

    expect(sink.element.getAttribute("data-mood")).toBe("sunny");
    expect(sink.element.querySelector("#card-1")!.innerHTML).toBe(
      "<p>fresh</p><p>more</p>",
    );
  });

  it("still applies a nested can-mirror's own attributes from the parent", async () => {
    const source = mountClient(elementFromHTML(board("<p>a</p>")));
    const sink = mountClient(elementFromHTML(board("<p>a</p>")));
    const incoming = wire(source.state) as any;
    incoming.children[1].attributes["data-pinned"] = "";
    sink.applyRemote(incoming);
    expect(
      sink.element.querySelector("#card-1")!.hasAttribute("data-pinned"),
    ).toBe(true);
  });

  it("creates a newly added nested can-mirror with its copied contents", async () => {
    const source = mountClient(elementFromHTML(`<ul id="board"></ul>`));
    const sink = mountClient(elementFromHTML(`<ul id="board"></ul>`));
    const li = document.createElement("li");
    li.id = "card-2";
    li.setAttribute("can-mirror", "");
    li.innerHTML = "<p>hello</p>";
    source.element.appendChild(li);
    await sync(source, sink);
    expect(sink.element.querySelector("#card-2")!.innerHTML).toBe(
      "<p>hello</p>",
    );
  });

  it("rebuilds the slot when a different nested can-mirror takes it", async () => {
    const source = mountClient(elementFromHTML(board("<p>one</p>")));
    const sink = mountClient(elementFromHTML(board("<p>one</p>")));
    const replacement = document.createElement("li");
    replacement.id = "card-9";
    replacement.setAttribute("can-mirror", "");
    replacement.innerHTML = "<p>nine</p>";
    source.element.replaceChild(
      replacement,
      source.element.querySelector("#card-1")!,
    );
    await sync(source, sink);
    expect(sink.element.querySelector("#card-1")).toBeNull();
    expect(sink.element.querySelector("#card-9")!.innerHTML).toBe(
      "<p>nine</p>",
    );
  });

  it("does not write into the parent when typing inside a nested can-mirror", async () => {
    const client = mountClient(elementFromHTML(board("<input />")));
    const before = JSON.stringify(client.state);
    const input = client.element.querySelector("input")!;
    input.value = "typed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(JSON.stringify(client.state)).toBe(before);
  });

  it("does not rewrite a nested can-mirror's copy when siblings change", async () => {
    const client = mountClient(elementFromHTML(board("<p>first</p>")));
    const root = client.state as any;
    const cardEntry = root.children[1];
    client.element.querySelector("#card-1")!.innerHTML = "<p>changed</p>";
    const li = document.createElement("li");
    li.textContent = "new";
    client.element.appendChild(li);
    await flush();

    expect(root.children).toHaveLength(3);
    expect(root.children[1]).toBe(cardEntry);
    expect(JSON.stringify(cardEntry)).toContain("first");
  });
});

describe("can-mirror: local style properties", () => {
  it("does not share playhtml's per-element --jiggle-delay", async () => {
    const client = mountClient(
      elementFromHTML(
        `<div id="s" style="color: red; --jiggle-delay: 0.31s;"><p>a</p></div>`,
      ),
    );
    expect((client.state as any).attributes.style).toBe("color: red;");

    client.element.style.setProperty("--jiggle-delay", "0.9s");
    await flush();
    expect((client.state as any).attributes.style).toBe("color: red;");
  });

  it("leaves out the style attribute when it only holds local properties", () => {
    const client = mountClient(
      elementFromHTML(`<div id="s" style="--jiggle-delay: 0.31s;"></div>`),
    );
    expect("style" in (client.state as any).attributes).toBe(false);
  });

  it("keeps the local --jiggle-delay when applying remote styles", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="s" style="--jiggle-delay: 0.1s;"></div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="s" style="--jiggle-delay: 0.7s;"></div>`),
    );
    source.element.style.color = "blue";
    await sync(source, sink);
    expect(sink.element.style.color).toBe("blue");
    expect(sink.element.style.getPropertyValue("--jiggle-delay").trim()).toBe(
      "0.7s",
    );

    source.element.style.removeProperty("color");
    await sync(source, sink);
    expect(sink.element.style.color).toBe("");
    expect(sink.element.style.getPropertyValue("--jiggle-delay").trim()).toBe(
      "0.7s",
    );
  });

  it("keeps semicolons inside style values intact", () => {
    const client = mountClient(
      elementFromHTML(
        `<div id="s" style="background: url('a;b.png'); --jiggle-delay: 0.2s;"></div>`,
      ),
    );
    expect((client.state as any).attributes.style).toBe(
      "background: url('a;b.png');",
    );
  });
});

describe("can-mirror: own presence", () => {
  it("publishes no presence until the visitor hovers or focuses", () => {
    expect(canMirrorInitializer.myDefaultAwareness).toBeUndefined();
    expect(canMirrorInitializer.defaultPresence).toBeUndefined();
    const client = mountClient(elementFromHTML(`<div id="a"></div>`));
    expect(client.published).toEqual([]);
  });

  it("publishes while hovering or focused and clears when idle again", () => {
    const client = mountClient(elementFromHTML(`<div id="a"><input /></div>`));
    const input = client.element.querySelector("input")!;

    client.element.dispatchEvent(new MouseEvent("mouseenter"));
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    client.element.dispatchEvent(new MouseEvent("mouseleave"));
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

    expect(client.published).toEqual([
      { hover: true, focus: false },
      { hover: true, focus: true },
      { hover: false, focus: true },
      undefined,
    ]);
  });
});

describe("can-mirror: other people's hover and focus", () => {
  it("publishes only this visitor's own hover, not one shown for someone else", () => {
    const client = mountClient(elementFromHTML(`<div id="a"><input /></div>`));
    const input = client.element.querySelector("input")!;
    client.setAwareness([{ hover: true, focus: false }]);

    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(client.published).toEqual([{ hover: false, focus: true }, undefined]);
  });

  it("keeps the attributes when someone else still hovers or focuses", () => {
    const element = elementFromHTML(`<div id="a"><input /></div>`);
    canMirrorInitializer.onMount!({
      getElement: () => element,
      setData: () => {},
      // Publishing re-renders with everyone's presence; another person is here.
      setMyAwareness: () =>
        canMirrorInitializer.updateElementAwareness!({
          element,
          awareness: [{ hover: true, focus: true }],
        } as any),
    } as any);
    element.dispatchEvent(new MouseEvent("mouseenter"));
    element.dispatchEvent(new MouseEvent("mouseleave"));
    const input = element.querySelector("input")!;
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(element.hasAttribute("data-playhtml-hover")).toBe(true);
    expect(element.hasAttribute("data-playhtml-focus")).toBe(true);
  });
});

describe("can-mirror: apply-side robustness", () => {
  it("is a no-op when incoming state already matches the DOM", async () => {
    const source = mountClient(
      elementFromHTML(`<div id="a" class="x">text</div>`),
    );
    const sink = mountClient(
      elementFromHTML(`<div id="a" class="x">text</div>`),
    );

    const before = sink.element.outerHTML;
    sink.applyRemote(wire(source.state));
    expect(sink.element.outerHTML).toBe(before);
  });

  it("removes an attribute the sink had but the incoming state lacks", async () => {
    const source = mountClient(elementFromHTML(`<div id="a"></div>`));
    const sink = mountClient(
      elementFromHTML(`<div id="a" data-stale="1"></div>`),
    );

    sink.applyRemote(wire(source.state));
    expect(sink.element.hasAttribute("data-stale")).toBe(false);
  });

  it("applies a deeply nested subtree", async () => {
    const html = `<div id="d"><section><h2>title</h2><p>body</p></section></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(`<div id="d"></div>`));

    sink.applyRemote(wire(source.state));
    expectMirrored(source.element, sink.element);
  });
});

describe("can-mirror: feedback-loop safety", () => {
  it("applying its own echoed state does not re-trigger the observer", async () => {
    const source = mountClient(elementFromHTML(`<ul id="l"></ul>`));

    const li = document.createElement("li");
    li.textContent = "one";
    source.element.appendChild(li);
    await flush();

    const stateAfterFirst = wire(source.state);

    // Echo our own write back through updateElement (as the runtime does).
    source.applyRemote(stateAfterFirst);
    await flush();

    // The observer must not have appended a duplicate or otherwise mutated
    // the shared state in response to its own applied update.
    expect((source.state as any).children.length).toBe(1);
    expect(source.element.children.length).toBe(1);
  });
});

describe("can-mirror: sequential operations stay convergent", () => {
  it("converges across a series of mixed edits", async () => {
    const html = `<div id="root" class="card"><h3>Title</h3><ul><li>a</li></ul></div>`;
    const source = mountClient(elementFromHTML(html));
    const sink = mountClient(elementFromHTML(html));

    // 1. attribute change
    source.element.setAttribute("data-open", "true");
    await sync(source, sink);

    // 2. add a child to the root
    const p = document.createElement("p");
    p.textContent = "note";
    source.element.appendChild(p);
    await sync(source, sink);

    // 3. change a nested child's text, then mutate a root attribute.
    source.element.querySelector("h3")!.firstChild!.textContent = "New Title";
    source.element.setAttribute("data-rev", "2");
    await sync(source, sink);

    // 4. remove the root-level <ul>
    source.element.removeChild(source.element.querySelector("ul")!);
    await sync(source, sink);

    expect(sink.element.getAttribute("data-open")).toBe("true");
    expect(sink.element.getAttribute("data-rev")).toBe("2");
    expect(sink.element.querySelector("h3")!.textContent).toBe("New Title");
    expect(sink.element.querySelector("ul")).toBeNull();
    expect(sink.element.querySelector("p")!.textContent).toBe("note");
    expectMirrored(source.element, sink.element);
  });
});

// --- CRDT-backed harness ---
//
// Each client owns a real @syncedstore/core store and Y.Doc. canMirror writes
// through doc.transact(() => mutator(proxy)) — the production path — and we move
// state between clients with Y.applyUpdate, the real merge. This validates that
// canMirror's array writes (splice/push only) survive the CRDT and that
// concurrent edits converge.
//
// Critically, the two clients share doc history: one client seeds the data and
// the other inherits it via an initial sync BEFORE either edits. This mirrors
// the runtime, where one client creates an element's data and peers receive it
// before mutating. (Seeding both docs independently would create two distinct
// CRDT arrays at the same key, and a merge would union them instead of
// reconciling — a split-brain that never happens in production.)

type StoreShape = { play: Record<string, Record<string, unknown>> };
const TAG = "can-mirror";

interface CrdtClient {
  element: HTMLElement;
  doc: Y.Doc;
  proxy: () => any;
  applyState: () => void;
}

function makeClientDoc() {
  const store = syncedStore<StoreShape>({ play: {} });
  const doc = getYjsDoc(store);
  return { store, doc };
}

function mountObserver(
  element: HTMLElement,
  doc: Y.Doc,
  proxy: () => any,
): CrdtClient {
  document.body.appendChild(element);
  canMirrorInitializer.onMount!({
    getElement: () => element,
    setData: (updater: any) => {
      // canMirror's observer only ever uses the mutator form.
      doc.transact(() => updater(proxy()));
    },
    setMyAwareness: () => {},
  } as any);
  return {
    element,
    doc,
    proxy,
    applyState() {
      canMirrorInitializer.updateElement!({
        element,
        data: wire(proxy()),
      } as any);
    },
  };
}

// A two-client "room" sharing doc history. Client A seeds the data; client B
// inherits A's doc state before mounting its own observer, so both edit the
// same underlying CRDT structures.
function makeRoom(id: string, elementA: HTMLElement, elementB: HTMLElement) {
  const a = makeClientDoc();
  a.store.play[TAG] = {};
  (a.store.play[TAG] as any)[id] = wire(
    canMirrorInitializer.defaultData!(elementA) as ElementState,
  );
  const aProxy = () => (a.store.play[TAG] as any)[id];

  // B inherits A's history (including the play/TAG structure and seed data)
  // entirely from A's update, so both edit the same underlying CRDT arrays.
  const b = makeClientDoc();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const bProxy = () => (b.store.play[TAG] as any)[id];

  return {
    a: mountObserver(elementA, a.doc, aProxy),
    b: mountObserver(elementB, b.doc, bProxy),
  };
}

// Merge both docs (bidirectional), the steady state after a real sync.
function mergeDocs(a: CrdtClient, b: CrdtClient) {
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
}

describe("can-mirror: CRDT-backed two-client sync", () => {
  it("propagates a child removal through a real Yjs merge", async () => {
    const html = `<div id="g"><img src="cat.jpg"><img src="cat.jpg"><img src="cat.jpg"></div>`;
    const { a, b } = makeRoom(
      "g",
      elementFromHTML(html),
      elementFromHTML(html),
    );

    a.element.removeChild(a.element.lastChild!);
    await flush();

    mergeDocs(a, b);
    b.applyState();

    expect(b.element.children.length).toBe(2);
    expect(b.proxy().children.length).toBe(2);
  });

  it("survives many sequential child mutations without array corruption", async () => {
    const { a, b } = makeRoom(
      "g",
      elementFromHTML(`<ul id="g"></ul>`),
      elementFromHTML(`<ul id="g"></ul>`),
    );

    // Add five, remove the middle three one at a time, add two more.
    for (let i = 0; i < 5; i++) {
      const li = document.createElement("li");
      li.textContent = `item ${i}`;
      a.element.appendChild(li);
      await flush();
    }
    a.element.removeChild(a.element.children[1]);
    await flush();
    a.element.removeChild(a.element.children[1]);
    await flush();
    a.element.removeChild(a.element.children[1]);
    await flush();
    for (let i = 5; i < 7; i++) {
      const li = document.createElement("li");
      li.textContent = `item ${i}`;
      a.element.appendChild(li);
      await flush();
    }

    mergeDocs(a, b);
    b.applyState();

    const labels = (txt: HTMLElement) =>
      Array.from(txt.querySelectorAll("li")).map((l) => l.textContent);
    // a started 0..4, removed indices 1,2,3 (items 1,2,3), then added 5,6.
    expect(labels(a.element)).toEqual(["item 0", "item 4", "item 5", "item 6"]);
    expect(labels(b.element)).toEqual(labels(a.element));
    // The CRDT array length must match the DOM — no orphaned/duplicated ops.
    expect(a.proxy().children.length).toBe(4);
  });

  it("converges when two clients edit different attributes concurrently", async () => {
    const html = `<div id="d"></div>`;
    const { a, b } = makeRoom(
      "d",
      elementFromHTML(html),
      elementFromHTML(html),
    );

    // Concurrent, non-conflicting attribute writes on each client.
    a.element.setAttribute("data-from-a", "1");
    b.element.setAttribute("data-from-b", "2");
    await flush();

    mergeDocs(a, b);
    a.applyState();
    b.applyState();

    // Both attributes survive the merge on both clients. Compare attribute
    // sets, not outerHTML: concurrent writes can serialize attributes in
    // different orders per client, which is semantically identical in HTML.
    const attrMap = (el: HTMLElement) =>
      Object.fromEntries(
        Array.from(el.attributes).map((at) => [at.name, at.value]),
      );
    for (const c of [a, b]) {
      expect(c.element.getAttribute("data-from-a")).toBe("1");
      expect(c.element.getAttribute("data-from-b")).toBe("2");
    }
    expect(attrMap(a.element)).toEqual(attrMap(b.element));
  });

  it("propagates class removal through a real Yjs merge", async () => {
    const html = `<div id="d" class="card"></div>`;
    const { a, b } = makeRoom(
      "d",
      elementFromHTML(html),
      elementFromHTML(html),
    );

    a.element.classList.add("active");
    await flush();
    mergeDocs(a, b);
    b.applyState();
    expect(b.element.className).toBe("card active");

    a.element.classList.remove("active");
    await flush();
    mergeDocs(a, b);
    b.applyState();

    expect(b.element.className).toBe("card");
    expect(b.proxy().attributes.class).toBe("card");
  });

  it("ignores local inspect class mutations without writing a Yjs update", async () => {
    const html = `<div id="d" class="card __playhtml-element"></div>`;
    const { a } = makeRoom("d", elementFromHTML(html), elementFromHTML(html));
    let updateCount = 0;
    a.doc.on("update", () => {
      updateCount++;
    });

    a.element.classList.add("ph-inspect-highlight");
    await flush();

    expect(updateCount).toBe(0);
    expect(a.proxy().attributes.class).toBe("card");
  });

  it("ignores local inspect child mutations without writing a Yjs update", async () => {
    const html = `<div id="d"><span>real</span></div>`;
    const { a } = makeRoom("d", elementFromHTML(html), elementFromHTML(html));
    let updateCount = 0;
    a.doc.on("update", () => {
      updateCount++;
    });

    const label = document.createElement("div");
    label.className = "ph-inspect-label";
    label.textContent = "local";
    a.element.appendChild(label);
    await flush();

    expect(updateCount).toBe(0);
    expect(a.proxy().children.length).toBe(1);
  });
});

describe("can-mirror: onMount cleanup", () => {
  it("stops observing and publishing after cleanup", async () => {
    const element = elementFromHTML(`<div id="m"><input type="text" /></div>`);
    document.body.appendChild(element);
    let writes = 0;
    const published: unknown[] = [];
    const cleanup = canMirrorInitializer.onMount!({
      getElement: () => element,
      setData: () => {
        writes += 1;
      },
      setMyAwareness: (value: unknown) => {
        published.push(value);
      },
    } as any);
    expect(typeof cleanup).toBe("function");
    expect((element as any).__playhtml_observer).toBeDefined();

    // Before cleanup, an attribute change writes and hovering publishes.
    element.setAttribute("data-color", "blue");
    element.dispatchEvent(new MouseEvent("mouseenter"));
    element.dispatchEvent(new MouseEvent("mouseleave"));
    await flush();
    expect(writes).toBeGreaterThan(0);
    expect(published).toEqual([{ hover: true, focus: false }, undefined]);
    const writesBeforeCleanup = writes;

    (cleanup as () => void)();
    expect((element as any).__playhtml_observer).toBeUndefined();

    element.setAttribute("data-color", "red");
    element.appendChild(document.createElement("span"));
    element.dispatchEvent(new MouseEvent("mouseenter"));
    element.dispatchEvent(new FocusEvent("focusin"));
    element.querySelector("input")!.dispatchEvent(
      new Event("input", { bubbles: true }),
    );
    element.dispatchEvent(new Event("change"));
    await flush();

    expect(writes).toBe(writesBeforeCleanup);
    expect(published).toEqual([{ hover: true, focus: false }, undefined]);
  });
});
