import { component, html } from "playhtml/component";

export default component({
  tag: "play-guestbook",
  about: "Visitors leave their name and a short note.",
  attributes: {
    prompt: { type: "text", default: "leave a note" },
    limit: {
      type: "number",
      default: 20,
      min: 1,
      max: 100,
      about: "notes shown",
    },
  },
  defaultData: { entries: {} },
  styles: `
    & { display: block; width: 100%; max-width: 26em; }
    form { display: flex; flex-wrap: wrap; gap: 0.4em; margin: 0 0 0.7em; }
    input { flex: 1 1 7em; min-width: 0; min-height: 2.6em; padding: 0 0.7em; font: inherit; border: 1.5px solid #1c1c1c; border-radius: 0.4em; background: #fff; color: #1c1c1c; }
    input[name="name"] { flex: 0 1 6.5em; }
    button { min-height: 2.6em; padding: 0 1em; font: inherit; font-weight: 700; color: #fffdf8; background: #1c1c1c; border: 0; border-radius: 0.4em; cursor: pointer; }
    ul { display: flex; flex-wrap: wrap; gap: 0.45em; margin: 0; padding: 0; list-style: none; max-height: 9.5em; overflow: auto; }
    li { padding: 0.2em 0.65em; overflow-wrap: anywhere; background: #fffdf8; color: #1c1c1c; border: 1.5px solid currentColor; border-radius: 0.4em; }
    b { color: var(--ink); }
  `,
  view: ({ data, setData, attrs, me }) => {
    const notes = Object.entries(data.entries)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, attrs.limit);
    return html`
      <form
        @submit=${(event) => {
          event.preventDefault();
          const fields = new FormData(event.target);
          const text = String(fields.get("note")).trim().slice(0, 140);
          const name = String(fields.get("name")).trim().slice(0, 24);
          if (!text) return;
          const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          setData((book) => {
            book.entries[id] = { name, text, color: me.color, at: Date.now() };
          });
          event.target.reset();
        }}
      >
        <input
          name="name"
          placeholder="name"
          aria-label="your name"
          maxlength="24"
        />
        <input
          name="note"
          placeholder=${attrs.prompt}
          aria-label="your note"
          maxlength="140"
        />
        <button>sign</button>
      </form>
      <ul>
        ${notes.map(
          ([, note]) =>
            html`<li>
              <b style="--ink: ${note.color}">${note.name || "someone"}</b>
              ${note.text}
            </li>`,
        )}
      </ul>
    `;
  },
});
