import { component, html } from "playhtml/component";

export default component({
  tag: "play-last-note",
  about: "One note. Writing a new one replaces it.",
  attributes: {
    paper: { type: "text", default: "#f8d9d9", about: "color of the note" },
  },
  defaultData: { text: "", at: 0 },
  defaultLocalData: { writing: false },
  styles: `
    & { display: inline-block; width: 12em; }
    form, div { display: grid; grid-template-rows: 1fr auto; gap: 0.5em; min-height: 11em; padding: 0.9em; color: #1c1c1c; background: var(--paper); border: 1.5px solid #1c1c1c; box-shadow: 3px 3px 0 #1c1c1c; transform: rotate(-1.5deg); }
    p { margin: 0; overflow-wrap: anywhere; font-size: 1.05em; line-height: 1.35; }
    textarea { width: 100%; padding: 0; font: inherit; line-height: 1.35; color: inherit; background: none; border: 0; outline: none; resize: none; }
    button { justify-self: start; min-height: 2.4em; padding: 0 0.9em; font: inherit; font-size: 0.9em; font-weight: 700; color: #1c1c1c; background: #fffdf8; border: 1.5px solid #1c1c1c; border-radius: 0.35em; cursor: pointer; }
  `,
  view: ({ data, setData, localData, setLocalData, attrs }) =>
    localData.writing
      ? html`
          <form
            style="--paper: ${attrs.paper}"
            @submit=${(event) => {
              event.preventDefault();
              const text = String(
                new FormData(event.target).get("text"),
              ).trim();
              if (text) setData({ text: text.slice(0, 120), at: Date.now() });
              setLocalData({ writing: false });
            }}
          >
            <textarea
              name="text"
              maxlength="120"
              aria-label="your note"
              autofocus
            ></textarea>
            <button>leave it</button>
          </form>
        `
      : html`
          <div style="--paper: ${attrs.paper}">
            <p>${data.text || "Nobody has left a note yet."}</p>
            <button @click=${() => setLocalData({ writing: true })}>
              ${data.text ? "replace it" : "write one"}
            </button>
          </div>
        `,
});
