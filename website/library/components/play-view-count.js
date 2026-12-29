import { component, html } from "playhtml/component";

export default component({
  tag: "play-view-count",
  about: "Counts visits. Each person adds one per visit.",
  attributes: {
    label: { type: "text", default: "visits" },
    digits: { type: "number", default: 5, min: 1, max: 9 },
  },
  defaultData: { visits: 0 },
  onVisit: ({ setData }) =>
    setData((counter) => {
      counter.visits += 1;
    }),
  styles: `
    & { display: inline-block; }
    div { display: grid; gap: 0.45em; padding: 0.7em; background: #e8a63a; color: #1c1c1c; border: 1.5px solid #1c1c1c; border-radius: 0.5em; box-shadow: 3px 3px 0 #1c1c1c; }
    .label { font-size: 0.8em; }
    .digits { display: flex; gap: 0.2em; }
    .digits i { width: 1.35em; padding: 0.15em 0; font: 600 1.35em/1.3 ui-monospace, monospace; text-align: center; background: #fffdf8; border: 1.5px solid #1c1c1c; border-radius: 0.2em; }
  `,
  view: ({ data, attrs }) => html`
    <div>
      <span class="label">${attrs.label}</span>
      <span class="digits" aria-label=${data.visits}>
        ${[...String(data.visits).padStart(attrs.digits, "0")].map(
          (digit) => html`<i>${digit}</i>`,
        )}
      </span>
    </div>
  `,
});
