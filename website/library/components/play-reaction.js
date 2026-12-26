import { component, html } from "playhtml/component";

export default component({
  tag: "play-reaction",
  about:
    "A reaction button. Everyone counts once, and pressing again takes it back.",
  attributes: { label: { type: "text", default: "\u2605" } },
  defaultData: { people: {} },
  styles: `
    & { display: inline-block; }
    button { display: inline-flex; align-items: center; gap: 0.5em; min-height: 2.75em; padding: 0 1.1em; font: inherit; font-weight: 700; color: #1c1c1c; background: #fffdf8; border: 1.5px solid #1c1c1c; border-radius: 99em; box-shadow: 2px 2px 0 #1c1c1c; cursor: pointer; }
    button:active { transform: translate(2px, 2px); box-shadow: none; }
    button[aria-pressed="true"] { background: #e8a63a; }
  `,
  view: ({ data, setData, attrs, me }) => {
    const mine = Boolean(data.people[me.pid]);
    return html`
      <button
        aria-pressed=${mine ? "true" : "false"}
        @click=${() =>
          setData((reaction) => {
            // Keyed by person, so two clicks at once never lose one.
            if (mine) delete reaction.people[me.pid];
            else reaction.people[me.pid] = true;
          })}
      >
        <span>${attrs.label}</span>
        <span>${Object.keys(data.people).length}</span>
      </button>
    `;
  },
});
