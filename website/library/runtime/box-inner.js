// Runs inside the box, next to a component nobody has reviewed. Everything here
// can be tampered with by that component, so the page never trusts a message
// from it: runtime/box.ts checks every one.
const { litSource, source } = window.__BOX__;
const post = (message) => parent.parent.postMessage({ playBox: message }, "*");
const blobUrl = (text) =>
  URL.createObjectURL(new Blob([text], { type: "text/javascript" }));

// The policy can't stop peer connections, so the box has none. The page's own
// nonce goes too, or the component could read it and start scripts elsewhere.
delete window.RTCPeerConnection;
delete window.webkitRTCPeerConnection;
delete window.__BOX__;
for (const node of document.querySelectorAll("script, meta[http-equiv]"))
  node.remove();

addEventListener("securitypolicyviolation", (event) => {
  post({ type: "blocked", what: event.blockedURI || event.violatedDirective });
});
addEventListener("error", (event) =>
  post({ type: "error", message: event.message }),
);
addEventListener("unhandledrejection", (event) =>
  post({
    type: "error",
    message: String(event.reason?.message ?? event.reason),
  }),
);

const clone = (value) =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

// Edits are recorded as small steps and replayed by the page on the shared
// data, so two people's edits merge the same way they do outside the box.
function recorder(target, path, steps) {
  return new Proxy(target, {
    get(object, key) {
      const value = object[key];
      if (Array.isArray(object) && (key === "push" || key === "splice")) {
        return (...args) => {
          steps.push({ path, call: key, args: clone(args) });
          return Array.prototype[key].apply(object, args);
        };
      }
      return value && typeof value === "object"
        ? recorder(value, [...path, String(key)], steps)
        : value;
    },
    set(object, key, value) {
      object[key] = value;
      steps.push({ path: [...path, String(key)], value: clone(value) });
      return true;
    },
    deleteProperty(object, key) {
      delete object[key];
      steps.push({ path: [...path, String(key)], remove: true });
      return true;
    },
  });
}

const root = document.getElementById("root");
let definition;
let lit;
let state = { data: {}, everyone: [], me: null, attrs: {} };
let localData;

function setData(next) {
  if (typeof next === "function") {
    const steps = [];
    const draft = clone(state.data) ?? {};
    next(recorder(draft, [], steps));
    if (!steps.length) return;
    state = { ...state, data: draft };
    post({ type: "edit", steps });
  } else {
    state = { ...state, data: clone(next) };
    post({ type: "replace", data: clone(next) });
  }
  queueRender();
}

function setLocalData(next) {
  if (typeof next === "function") {
    const draft = clone(localData) ?? {};
    next(draft);
    localData = draft;
  } else localData = next;
  queueRender();
}

function setMyPresence(next) {
  const presence =
    typeof next === "function"
      ? ((draft) => next(draft) ?? draft)(clone(state.me?.presence) ?? {})
      : next;
  post({ type: "presence", presence: clone(presence) });
}

let queued = false;
function queueRender() {
  if (queued) return;
  queued = true;
  // A timer, not an animation frame: hidden boxes on the publish page still
  // have to render for the checks to run.
  setTimeout(() => {
    queued = false;
    render();
  }, 0);
}

function render() {
  if (!definition || !state.me) return;
  try {
    lit.render(
      definition.view({
        ...state,
        localData,
        element: root,
        setData,
        setLocalData,
        setMyPresence,
        requestUpdate: queueRender,
      }),
      root,
    );
    post({ type: "rendered", text: root.innerText.slice(0, 200) });
  } catch (error) {
    post({ type: "error", message: error.message });
  }
}

addEventListener("message", (event) => {
  if (event.source !== parent.parent) return;
  const message = event.data?.playBox;
  if (!message) return;
  if (message.type === "state") {
    state = message.state;
    if (message.look) {
      root.style.color = message.look.color;
      root.style.fontFamily = message.look.font;
    }
    render();
  }
  if (message.type === "visit") definition.onVisit?.({ setData });
  // The publish page presses the first thing it can find to see if an edit
  // reaches the other window.
  if (message.type === "try") {
    const target = root.querySelector(
      "button, input[type=checkbox], [role=button]",
    );
    if (target) target.click();
    else
      root.firstElementChild?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
  }
});

try {
  const litUrl = blobUrl(litSource);
  lit = await import(litUrl);
  const kit = blobUrl(
    `export { html, svg, nothing } from "${litUrl}";\nexport const component = (definition) => definition;`,
  );
  const module = await import(
    blobUrl(
      source.replaceAll(/(["'])playhtml\/component\1/g, JSON.stringify(kit)),
    )
  );
  definition = module.default;
  if (!definition?.view)
    throw new Error("No component({ view }) was exported.");
  localData = clone(definition.defaultLocalData);
  const style = document.createElement("style");
  const nested = [];
  const rest = (definition.styles ?? "").replace(
    /@keyframes[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g,
    (block) => (nested.push(block), ""),
  );
  style.textContent = `#root {\n${rest}\n}\n${nested.join("\n")}`;
  document.head.append(style);
  new ResizeObserver(() => {
    post({ type: "size", height: root.offsetHeight, width: root.offsetWidth });
  }).observe(root);
  if (definition.every) setInterval(render, Math.max(50, definition.every));
  post({
    type: "hello",
    manifest: clone({
      tag: definition.tag,
      about: definition.about,
      attributes: definition.attributes ?? {},
      defaultData: definition.defaultData ?? {},
      defaultPresence: definition.defaultPresence ?? null,
      sound: Boolean(definition.sound),
      every: definition.every ?? 0,
      countsVisits: Boolean(definition.onVisit),
    }),
  });
} catch (error) {
  post({ type: "error", message: error.message });
}
